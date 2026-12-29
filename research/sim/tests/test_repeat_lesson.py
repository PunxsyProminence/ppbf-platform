"""ALGO-REPEAT-LESSON-DESIGN: the twins against the app's own answers, the season's rules, the counts and the command (tiny)."""

import hashlib
import json
import math
import random
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import repeat_lesson  # noqa: E402
from ppbf_sim import lesson_series, run_a, run_lesson, single_case  # noqa: E402
from repeat_sim import rules, run, season  # noqa: E402

GOLDEN = json.loads((Path(__file__).parent.parent / "golden" / "lesson_repeat.json").read_text(encoding="utf-8"))
STARTS = json.loads((Path(__file__).parent.parent / "golden" / "lesson_start.json").read_text(encoding="utf-8"))
PRINTS = {
    0: ("c8a4c3be9220", "882fcf1757c6", "a0f3868bd26b"),
    1: ("c8a4c3be9220", "882fcf1757c6", "a0f3868bd26b"),
    2: ("c8a4c3be9220", "882fcf1757c6", "a0f3868bd26b"),
    3: ("dacc06d625b3", "b72fd44069ee", "a0f3868bd26b"),
    4: ("e666b75a2c22", "b946ad6d3006", "fe33b5687658"),
}
SWITCH_PRINT = "c36c0a7ec070"
HOUR, DAY = season.HOUR_MS, rules.DAY_MS


def _sessions(rows):
    return [(at, coach, [(c.isupper(), c.lower()) for c in chances]) for at, coach, chances in rows]


def test_the_constants_are_the_approved_ones():
    approved = GOLDEN["approved"]
    assert (run_lesson.FLOORS[rules.FLOOR], run_lesson.CEILINGS[rules.CEILING]) == (approved["minimumNonoverlap"], approved["maximumBaselineTrend"])
    assert rules.RETENTION_DAYS == approved["retentionWindowDays"]
    assert approved["minimumTransferContexts"] == approved["minimumRetentionObservations"] == 1
    assert rules.POINTS == approved["baselinePoints"] == approved["afterPoints"]
    assert (rules.PROBE_FROM_MS, rules.PROBE_TO_MS) == (approved["delayedProbe"]["minimumHours"] * HOUR, approved["delayedProbe"]["withinDays"] * DAY)
    assert rules.NEEDED == {name: label["demonstrations"] for name, label in approved["labels"].items()}
    assert [name for name, label in approved["labels"].items() if label["staggered"] and label["delayedProbe"]] == list(run.DECIDING)
    assert rules.FAULTS_IN_A_ROW == approved["regressionAfterConsecutive"]
    assert run.LIMIT == approved["alpha"]


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=lambda c: c["id"])
def test_golden_lessons(case):
    lessons, blockers = [], []
    for given in case["lessons"]:
        before, after = _sessions(given["before"]), _sessions(given["after"])
        blockers.append(rules.engine_blockers(before, after, given["start"], given["end"], given["look"], "a"))
        lessons.append({**{k: given[k] for k in ("drill", "start", "end", "standing")}, "look": given["look"] if given["looked"] else None,
                        "eligible": not blockers[-1], "probe": rules.probe_failure(before, after, given["start"], given["end"])})
    for i, (lesson, expected) in enumerate(zip(lessons, case["expected"], strict=True)):
        name, behind = rules.label(lesson, lessons)
        assert {"openAlongside": [lessons.index(o) for o in rules.open_alongside(lesson, lessons)], "label": name,
                "behind": [lessons.index(o) for o in behind]} == {k: expected[k] for k in ("openAlongside", "label", "behind")}
        if expected["blockers"] is not None:
            assert (blockers[i], lesson["probe"]) == (expected["blockers"], expected["probe"])


def _ms(text):
    return None if text is None else round(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000)


def test_golden_snapshot_when_begun():
    saves = [(save["name"], _ms(save["at"])) for save in STARTS["saves"]]
    tiers = {save["name"]: save["tier"] for save in STARTS["saves"]}
    for answer in STARTS["answers"]:
        name = rules.snapshot_when_begun(saves, _ms(answer["start"]), _ms("2027-01-01T00:00:00Z"))
        assert (name, tiers.get(name) == "established") == (answer["current"], answer["established"])
    assert {answer["current"] for answer in STARTS["answers"]} == {None, "first", "dated back", "again", "lapsed again"}


def test_the_series_and_the_probe_of_one_setting_read_only_that_setting():
    before = _sessions([[i * 3 * DAY, "x", "Ab"] for i in range(5)])
    after = _sessions([[(15 + i * 3) * DAY, "x", chances] for i, chances in enumerate(["bb", "aB", "ab", "ab", "ab", "ab"])])
    start = 12 * DAY + HOUR
    assert (rules.rates(before), rules.rates(before, "a")) == ((0.5,) * 5, (1.0,) * 5)
    assert rules.rates(after, "a") == (0.0,) * 5 and len(rules.rates(after)) == 6
    assert rules.engine_blockers(before, after, start, start, 31 * DAY, "a", "a") == []
    assert rules.probe_failure(before, after, start, start, "a") is None  # day 18: day 15 has no chance in setting a
    assert rules.probe_failure(before, after, start, start, "c") == "NO_DELAYED_PROBE_IN_WINDOW"


@pytest.mark.parametrize("chances,best,expected", [
    (["AAA"], 0.9, 0),
    (["A", "A", "A"], 0.9, 2),
    (["AA", "aa", "AA"], 0.9, None),
    (["AA", "Aa", "AA"], 0.9, None),  # half a session of faults is outside a 0.9 range, and breaks the run
    (["AA", "Aa", "AA"], 0.5, 1),  # inside a 0.5 range it counts, and is the third in a row
    (["AA", "aA", "Aa"], 0.5, None),  # a clear chance breaks the run
    (["AA", "AA"], 0.9, 1),
    (["aa", "AAa"], 0.0, None),
    (["AAAa"], 0.0, 0),
    ([], 0.5, None),
])
def test_three_faults_in_a_row_back_inside_the_baseline_range(chances, best, expected):
    assert rules.relapsed_at(_sessions([[i * DAY, "x", each] for i, each in enumerate(chances)]), best) == expected


def test_the_limit_counts_from_the_session_that_reached_the_tier():
    assert [rules.within_limit(n, 8) for n in (0, 8, 9)] == [True, True, False]


def test_the_short_way_to_ruling_c_is_the_twin():
    rng, words = random.Random(3), set()
    policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": 0.96, "maximumBaselineTrend": 0.2}
    for _ in range(300):
        n = rng.choice([4, 5, 9, 14])
        before = [sum(rng.random() < 0.9 for _ in range(10)) / 10 for _ in range(n)]
        after = [sum(rng.random() < rng.choice([0.3, 0.9]) for _ in range(10)) / 10 for _ in range(5)]
        twin = single_case.assess_ruling_c({"baseline": before, "treatment": after, "direction": "decrease"}, policy, run_a.CONTROL_RULE)["verdict"]
        assert rules.ruling_c(tuple(before), tuple(after)) == twin
        words.add(twin)
    assert len(words) == 4


REAL = {**run.BASE, "chances": 10, "level": 0.95, "effect": 0.1, "works": "all", "sessions": 208, "trained": 1 / 3}


def _seasons(cell, option, delay=8, off=(), seeds=range(60)):
    return [season.athlete(random.Random(seed), cell, option, delay, off) for seed in seeds]


def _tier(sessions, day, only=None):
    shown = [(at // DAY, [fault for fault, setting in chances if only in (None, setting)]) for at, _, chances in sessions]
    return not lesson_series.established_counts([(d, s) for d, s in shown if s], day)["shortfalls"]


@pytest.mark.parametrize("option", run.OPTIONS)
def test_every_lesson_keeps_the_rules_it_is_meant_to_keep(option):
    cells = [{**REAL, "lasts": run.EIGHT_WEEKS}, {**REAL, "effect": 0.0, "works": "none"}]
    if option == 4:
        cells = [{**cell, "behaviours": 3, "onset": onset, "link": 0.5} for cell in cells for onset in (0, 12)]
    seen = 0
    for cell in cells:
        for lessons in _seasons(cell, option, seeds=range(50)):
            for i, lesson in enumerate(lessons):
                seen += 1
                assert not rules.open_alongside(lesson, lessons)
                before, unit = lesson["before"], lesson["unit"]
                last = before[-1][0]
                assert lesson["start"] == last + 2 * HOUR and lesson["after"][0][0] > lesson["start"]
                assert len(rules.rates(lesson["after"], unit.only)) == rules.POINTS and lesson["look"] == lesson["after"][-1][0] + HOUR
                assert before[0][0] >= last - 84 * DAY
                if option != 2:  # it reads only since the relapse
                    assert _tier(before, last // DAY, unit.only)
                assert i == 0 or lessons[i - 1]["look"] < lesson["start"]
                assert lesson["blockers"] == rules.engine_blockers(before, lesson["after"], lesson["start"], lesson["start"], lesson["look"],
                                                                   unit.only or 0, unit.only)
                assert lesson["eligible"] == (not lesson["blockers"])
    assert seen > 100


def _starts(lessons):
    """How many sessions after the first lesson each one began."""
    return [round((lesson["start"] - lessons[0]["start"]) / DAY * 2 / 7) for lesson in lessons]


def test_today_no_lesson_starts_past_the_limit_and_option_1_needs_a_pass_that_was_taken_back():
    cell = {**REAL, "lasts": run.EIGHT_WEEKS}
    alike = {**cell, "effect": 0.0, "works": "none", "level": 0.9}
    for delay in run.DELAYS:
        assert {o["waited"] for each in _seasons({**alike, "waits": True}, 0, delay) for o in each} == {delay}
        assert {o["waited"] for each in _seasons(alike, 0, delay, seeds=range(300)) for o in each} == ({0} if delay == 3 else {0, 5, 6, 7, 8})
    short = {**cell, "lasts": 18, "chances": 2}  # back before the first count is over
    assert max(_starts(lessons)[-1] for lessons in _seasons(short, 0, seeds=range(200)) if lessons) <= 8
    # Part of the fault left, and the one-fault rule off: a lesson can pass while the pattern still stands, and another can follow.
    part, later, followed = {**REAL, "level": 0.98, "effect": 0.8, "lasts": run.EIGHT_WEEKS}, 0, 0
    for lessons in _seasons(cell, 1) + _seasons(part, 1, off=("one_fault",), seeds=range(200)):
        for i, lesson in enumerate(lessons):
            followed += i > 0 and lessons[i - 1]["eligible"] and _starts(lessons)[i] <= 8
            if _starts(lessons)[i] > 8:
                later += 1
                assert any(  # some lesson passed and was taken back before the one after it began
                    earlier["eligible"] and rules.relapsed_at([s for s in lesson["before"] if earlier["look"] < s[0] < after["start"]], earlier["best"]) is not None
                    for earlier, after in zip(lessons, lessons[1:i + 1]))
    assert later > 5 and followed > 5


def test_a_lesson_that_holds_gets_no_second_lesson_on_its_behaviour():
    for option in (0, 1, 2):
        assert all(sum(lesson["eligible"] for lesson in lessons) <= 1 for lessons in _seasons({**REAL, "effect": 0.01}, option))


def test_a_fresh_window_starts_at_the_relapse():
    fresh = [lesson for lessons in _seasons({**REAL, "lasts": run.EIGHT_WEEKS}, 2) for i, lesson in enumerate(lessons)
             if _starts(lessons)[i] > 8]
    assert fresh and all(lesson["before"][0][0] > 0 and lesson["unit"].since > 0 for lesson in fresh)
    assert min(len(lesson["before"]) for lesson in fresh) < 15  # not 25


def test_options_3_and_4_aim_at_another_setting_or_behaviour():
    three = [lesson for lessons in _seasons({**REAL, "spread": 0.0}, 3) for lesson in lessons]
    assert {(o["unit"].only, o["unit"].trained, o["unit"].behaviour) for o in three} == {(0, 0, 0), (1, 1, 0), (2, 2, 0)}
    four = [lesson for lessons in _seasons({**REAL, "effect": 0.01, "behaviours": 3, "onset": 12}, 4) for lesson in lessons]
    assert {(o["unit"].only, o["unit"].trained, o["unit"].behaviour) for o in four} == {(None, 0, 0), (None, 0, 1), (None, 0, 2)}
    replicated = [o for o in four if o["label"] == "worked_replicated"]
    assert replicated and all(len({each["unit"].behaviour for each in o["behind"]}) == 3 for o in replicated)


def test_only_the_first_works_when_only_the_first_should():
    first = [lesson for lessons in _seasons({**REAL, "works": "first", "lasts": run.EIGHT_WEEKS}, 1) for lesson in lessons[1:]]
    assert first and not any(lesson["worked"] for lesson in first)
    four = [o for lessons in _seasons({**REAL, "works": "first", "behaviours": 3}, 4) for o in lessons]
    assert all(o["worked"] == (o["unit"].behaviour == 0) for o in four) and len({o["worked"] for o in four}) == 2


def test_a_lesson_on_top_of_a_gain_that_does_it_all_has_done_nothing():
    again = [each for option in (0, 1) for each in _seasons({**REAL, "effect": 0.7, "level": 0.98}, option, off=("limit",)) if len(each) > 1]
    assert again and all([o["worked"] for o in each] == [True] + [False] * (len(each) - 1) for each in again)
    spread = [each for each in _seasons({**REAL, "effect": 0.8}, 3) if len({o["unit"].only for o in each}) > 1]
    alone = [each for each in _seasons({**REAL, "spread": 0.0}, 3) if len({o["unit"].only for o in each}) > 1]
    assert spread and alone and not any(o["worked"] for each in spread for o in each[1:])
    for each in alone:
        firsts = {o["unit"].only: o for o in reversed(each)}
        assert all(o["worked"] for o in firsts.values())
    relapse = [each for each in _seasons({**REAL, "lasts": run.EIGHT_WEEKS}, 1) if _starts(each)[-1:] > [16]]
    assert relapse and all(each[-1]["worked"] for each in relapse if each[-1]["start"] - each[-2]["start"] >= 56 * DAY)


def test_the_tier_needs_the_fault_in_three_settings_except_where_a_setting_stands_alone():
    cell = {**REAL, "chances": 2, "trained": 0.9, "works": "none", "effect": 0.0}
    seen = [len({setting for *_, chances in o["before"] for fault, setting in chances if fault}) for option in (0, 1, 2) for each in _seasons(cell, option) for o in each]
    assert seen and set(seen) == {3}
    bar = json.loads((Path(__file__).parent.parent / "golden" / "lesson_series.json").read_text(encoding="utf-8"))["approved"]["established"]
    assert bar["minimumContexts"] == season.CONTEXTS


@pytest.mark.parametrize("works,expected", [("first", [True, False, False]), ("not_first", [False, True, True]), ("not_third", [True, True, False]),
                                            ("all", [True] * 3), ("none", [False] * 3)])
def test_which_lessons_work(works, expected):
    assert [season._works({"effect": 0.1, "works": works}, turn) for turn in range(3)] == expected
    assert not season._works({"effect": 0.0, "works": works}, 1)


def test_a_lesson_a_trend_and_a_colleague_move_the_faults_the_way_they_should():
    def after(**change):
        lessons = [lesson for o in _seasons({**REAL, "works": "none", "effect": 0.0, **change}, 0) for lesson in o]
        rates = [rate for lesson in lessons for rate in rules.rates(lesson["after"])]
        return sum(rates) / len(rates)
    same = after()
    assert after(effect=0.1, works="all") < after(effect=0.5, works="all") < after(story="coach_60") < after(story="coach_80") < same
    assert after(trend=0.1) < same
    assert after(effect=0.1, works="all") < after(effect=0.1, works="all", spread=0.0) < same


def test_a_gain_reaches_other_settings_and_behaviours_only_as_far_as_it_is_told_to():
    cell = {"spread": 0.5, "carry": 0.1, "step": 2.0}
    assert season._shifts([(10, 1, 0)], 9, cell, 2) == [[0.2, 0.1, 0.1], [2.0, 1.0, 1.0]]
    assert season._shifts([(10, 1, 0)], 10, cell, 2) == season._shifts([], 0, cell, 2) == [[0.0] * 3] * 2
    assert season._shifts([(10, 0, 0), (10, 0, 2)], 1, {**cell, "spread": 0.0}, 1) == [[2.0, 0.0, 2.0]]


def test_the_colleague_takes_most_sessions_only_while_a_lesson_waits_for_its_look():
    lessons = [o for each in _seasons({**REAL, "works": "none", "effect": 0.0, "story": "coach_80"}, 0) for o in each]
    before, after = ([coach == "b" for o in lessons for _, coach, _ in o[side]] for side in ("before", "after"))
    assert sum(after) / len(after) == pytest.approx(0.8, abs=0.06) and sum(before) / len(before) < 0.4


THREE = {**REAL, "works": "none", "effect": 0.0, "behaviours": 3}


def test_behaviours_share_their_ups_and_downs_as_far_as_they_are_linked():
    def together(link):
        pairs = []
        for lessons in _seasons({**THREE, "level": 0.9, "link": link}, 4):
            rate = {o["unit"].behaviour: {s[0]: r for s, r in zip(o["before"], rules.rates(o["before"]))} for o in lessons}
            pairs += [(a, rate[1][at]) for at, a in rate.get(0, {}).items() if at in rate.get(1, {})]
        x, y = zip(*pairs)
        mean_x, mean_y = sum(x) / len(x), sum(y) / len(y)
        spread = sum((a - mean_x) ** 2 for a in x) * sum((b - mean_y) ** 2 for b in y)
        return sum((a - mean_x) * (b - mean_y) for a, b in pairs) / spread ** 0.5
    assert together(1.0) > 0.4 > 0.2 > abs(together(0.0))


def test_the_count_that_runs_out_first_is_taken_first_and_a_trend_starts_with_its_behaviour(monkeypatch):
    units, passed_over = [], 0
    monkeypatch.setattr(season, "Unit", lambda *a, real=season.Unit: units.append(real(*a)) or units[-1])
    for seed in range(300):
        units.clear()
        for lesson in season.athlete(random.Random(seed), {**THREE, "level": 0.97}, 4, 8):
            done = len([1 for day, _ in lesson["unit"].tier_sessions if day * DAY < lesson["start"]])
            for other in units:
                if other.reached and done - 8 <= other.reached <= done and rules.snapshot_when_begun(other.saves, lesson["start"], lesson["start"]):
                    assert lesson["unit"].reached <= other.reached
                    passed_over += lesson["unit"].reached < other.reached
    assert passed_over > 0
    late = _seasons({**THREE, "level": 0.95, "trend": 0.1, "onset": 30}, 4)
    assert sum(any(o["unit"].behaviour == 2 for o in lessons) for lessons in late) > 20


def test_a_fault_that_goes_by_itself_is_away_a_third_or_a_quarter_of_the_time():
    for story, share in (("goes_fast", 6 / 18), ("goes_slow", 10 / 40)):
        gone = season.away(random.Random(1), story)
        states = [next(gone) for _ in range(40_000)]
        assert not states[0] and sum(states) / len(states) == pytest.approx(share, abs=0.02)
        turns = sum(a != b for a, b in zip(states, states[1:]))
        assert turns / 40_000 == pytest.approx(2 / sum(season.AWAY[story]), rel=0.1)
    steady = season.away(random.Random(1), "steady")
    assert not any(next(steady) for _ in range(100))


def test_switches_open_what_they_name():
    cell = {**REAL, "lasts": run.EIGHT_WEEKS}
    def starts(off):
        return [_starts(lessons) for lessons in _seasons(cell, 0, off=off, seeds=range(30)) if lessons]
    assert max(s[-1] for s in starts(("limit",))) > 8
    alike = {**cell, "effect": 0.0, "works": "none"}
    assert any(rules.open_alongside(o, each) for each in _seasons(alike, 0, off=("overlap",), seeds=range(30)) for o in each)
    lessons = [lesson for each in _seasons(cell, 0, off=("limit", "d23", "baseline")) for lesson in each]
    assert any(not _tier(lesson["before"], lesson["before"][-1][0] // DAY) for lesson in lessons)
    assert all(lesson["probe"] is None for each in _seasons(cell, 0, off=("probe",)) for lesson in each)
    off = [lesson for each in _seasons({**cell, "effect": 0.5}, 0, off=("one_fault",)) for lesson in each]
    assert any(lesson["eligible"] and "POST_INTERVENTION_REGRESSION" in lesson["blockers"] for lesson in off)
    trend = [lesson for each in _seasons({**cell, "level": 0.9}, 0, off=("trend",)) for lesson in each]
    assert any("SCD_BASELINE_UNSTABLE" in rules.engine_blockers(o["before"], o["after"], o["start"], o["start"], o["look"], 0) and "SCD_BASELINE_UNSTABLE" not in o["blockers"]
               for o in trend)
    kept = [lesson for each in _seasons(cell, 0, off=("snapshot", "limit")) for lesson in each]
    assert any(not _tier(lesson["before"], lesson["before"][-1][0] // DAY) for lesson in kept)


def test_the_one_fault_rule_off_from_the_same_lessons_is_a_second_season():
    for option, extra in ((0, {}), (3, {"spread": 0.0}), (4, {"behaviours": 3, "onset": 12})):
        cell = {**REAL, "effect": 0.3, **extra}
        for with_rule, without in zip(_seasons(cell, option), _seasons(cell, option, off=("one_fault",))):
            short = season.one_fault_off(with_rule)
            assert [(o["label"], o["week"], len(o["behind"])) for o in short] == [(o["label"], o["week"], len(o["behind"])) for o in without]


def test_a_label_is_false_when_any_lesson_behind_it_did_nothing():
    did, nothing = {"worked": True}, {"worked": False}
    def lesson(own, name, behind, week):
        return {**own, "label": name, "behind": behind, "week": week}
    tally = run.new_tally()
    run.count(tally, [lesson(did, "improved_after", [did], 6), lesson(nothing, None, [], 9), lesson(did, "likely_worked", [nothing, did], 12)])
    run.count(tally, [lesson(did, "worked_replicated", [did, did, did], 20)])
    run.count(tally, [lesson(nothing, "improved_after", [nothing], 6)])
    run.count(tally, [])
    assert (tally["athletes"], tally["taught"], tally["lessons"]) == (4, 3, 5)
    assert tally["improved_after"] == {"athletes": 3, "true": 2, "false": 1, "given": 4, "given_false": 1, "weeks": {"6": 1, "20": 1}}
    assert tally["likely_worked"] == {"athletes": 2, "true": 1, "false": 1, "given": 2, "given_false": 1, "weeks": {"20": 1}}
    assert tally["worked_replicated"] == {"athletes": 1, "true": 1, "false": 0, "given": 1, "given_false": 0, "weeks": {"20": 1}}


def _record(works, false, athletes=0, taught=10_000, capped=0):
    tally = run.new_tally()
    tally.update(athletes=10_000, taught=taught, capped=capped)
    tally["likely_worked"].update({"false": false, "true": athletes, "athletes": athletes})
    return {"cell": {"works": works, "n": false}, "tally": {name: tally for name in run.FAULT_RULES}}


def test_an_option_holds_only_when_every_cell_and_label_does():
    records = [_record("none", 0) for _ in range(190)] + [_record("first", 400), _record("all", 0, 2_500), _record("all", 0, 7_500)]
    judged = run.judge(records)
    assert judged["false_cells"] == 191 and judged["z"] == 1.6449  # one-sided 95%, however many cells
    assert judged["as_built"]["worst"]["likely_worked"]["false"] == 400
    assert judged["as_built"]["result"] == "holds" and judged["as_built"]["never_given"] == ["worked_replicated"] and judged["as_built"]["mean_reach"]["likely_worked"] == 0.5
    def result(record):
        return run.judge([*records, record])["as_built"]["result"]
    assert result(_record("first", 480)) == "cannot tell"  # 4.8% itself, over 5% at its bound
    assert result(_record("first", 401, taught=8_000)) == "fails"  # over 5% of those who were taught, 4% of all
    assert result(_record("none", 0, taught=40)) == "cannot tell"  # too few to say
    assert result(_record("none", 0, taught=1_000)) == "holds"
    assert run.judge([_record("none", 0), _record("all", 0)])["as_built"]["result"] == "never given"  # a label nobody gets proves nothing
    assert result(_record("none", 0, taught=0)) == "cannot tell"
    assert result(_record("none", 0, taught=4_900, capped=1)) == "cannot tell"  # it hit the cap, whatever its bound
    assert result(_record("none", 401, taught=4_900, capped=1)) == "cannot tell"  # nor can it fail the option
    assert run.judge([*records, _record("none", 0, taught=4_900, capped=1)])["as_built"]["capped"][0]["athletes"] == 10_000


@pytest.mark.parametrize("rule", run.FAULT_RULES)
@pytest.mark.parametrize("label", run.DECIDING)
def test_each_label_decides_by_itself(label, rule):
    def result(false):
        record = _record("none", 0, taught=5_000)
        record["tally"][rule][label]["false"] = false
        return run.judge([record, _record("all", 0, 5_000)])[rule]["result"]
    assert [result(false) for false in (224, 225, 250, 251)] == ["holds", "cannot tell", "cannot tell", "fails"]


def test_the_bound_allows_what_the_exact_one_does_at_the_registered_size():
    def result(false):
        return run.judge([_record("none", false, taught=5_000), _record("all", 0, 5_000)])["as_built"]["result"]
    assert (result(224), result(225), result(250), result(251)) == ("holds", "cannot tell", "cannot tell", "fails")

    def at_most(k, n=5_000, p=run.LIMIT):  # the binomial's own chance of k or fewer false at a true rate of 5%
        return math.fsum(math.exp(math.lgamma(n + 1) - math.lgamma(i + 1) - math.lgamma(n - i + 1) + i * math.log(p) + (n - i) * math.log1p(-p))
                         for i in range(k + 1))
    assert at_most(224) <= 0.05 < at_most(225)


def test_each_option_is_picked_alone_and_a_tie_goes_to_the_shorter_delay():
    def judged(holds, reach):
        return {"as_built": {"result": "holds" if holds else "never given", "mean_reach": {"likely_worked": reach}}}
    assert run.select({"0": {"3": judged(False, 0.9), "8": judged(False, 0.9)}, "1": {"3": judged(True, 0.1), "8": judged(True, 0.2)},
                       "2": {"3": judged(True, 0.1), "8": judged(False, 0.9)}, "3": {"3": judged(True, 0.1), "8": judged(True, 0.1)}}) == {
        "0": None, "1": "8", "2": "3", "3": "3"}


def test_the_cells_are_the_registered_ones():
    sizes = {option: (len(run.false_cells(option)), len(run.real_cells(option))) for option in run.OPTIONS}
    assert sizes == {0: (444, 192), 1: (444, 192), 2: (444, 192), 3: (636, 384), 4: (984, 384)}
    for option in run.OPTIONS:
        cells = run.false_cells(option) + run.real_cells(option)
        assert len({run_a.cell_key("repeat", cell) for cell in cells}) == len(cells)
        parts = [job[0] for part in range(1, repeat_lesson.PARTS[option] + 1) for job in repeat_lesson.jobs("exploration", option, 8, part, False)]
        assert sorted(run_a.cell_key("", c) for c in parts) == sorted(run_a.cell_key("", c) for c in cells)
        for name in run.SENSITIVITY:
            keys = [run_a.cell_key("repeat", cell) for cell in run.sensitivity_cells(option, name)]
            assert len(set(keys)) == len(keys) and bool(keys) == (option == 4 or name not in run.ONLY_OPTION_4)
    assert (len(run.SWITCHED_OFF), len(run.switch_cells())) == (38, 12)
    registered = (repeat_lesson.OUT / "PREREGISTRATION.md").read_text(encoding="utf-8")
    for seed in repeat_lesson.SEEDS.values():
        assert str(seed) in registered


def test_a_cell_where_nobody_is_taught_stops_at_the_cap(monkeypatch):
    monkeypatch.setattr(season, "athlete", lambda *_: [])
    _, tallies = run.run_chunk((0, run.BASE, 0, 8, (), (1, "cap"), 0, 2, "taught"))
    assert [(t["athletes"], t["taught"], t["capped"]) for t in tallies.values()] == [(600, 0, 1)] * 2
    _, tallies = run.run_chunk((0, run.BASE, 0, 8, (), (1, "cap"), 0, 700, "athletes"))
    assert [(t["athletes"], t["capped"]) for t in tallies.values()] == [(700, 0)] * 2


def _gain(start, until, setting_trained=0, behaviour=0):
    return until, behaviour, setting_trained, {"start": start * DAY}


def test_what_counts_as_having_done_something():
    cell = {**REAL, "effect": 0.5, "spread": 0.0, "behaviours": 2, "carry": 0.0, "step": 1.0}
    def did(only, earlier, until=99, days=(11, 14)):
        lesson = {"unit": SimpleNamespace(behaviour=0, only=only), "start": 10 * DAY, "after": [(day * DAY, "a", []) for day in days]}
        mine = [(until, 0, only or 0, lesson)] if until else []
        return season._changed(lesson, earlier + mine, cell, 2)
    assert did(None, []) and not did(None, [], until=0)
    assert not did(None, [_gain(1, 99)])  # an earlier gain already does all of it
    assert not did(None, [_gain(1, 99)], until=5)
    assert did(None, [_gain(1, 12)])  # it runs out before the look: one session is enough
    assert did(1, [_gain(1, 99, 0)]) and not did(1, [_gain(1, 99, 1)])  # only the setting it is measured in
    assert not season._changed({"unit": SimpleNamespace(behaviour=0, only=1), "start": 10 * DAY, "after": [(11 * DAY, "a", [])]},
                               [(99, 0, 0, {"start": 1 * DAY})], cell, 2)


def test_reach_is_over_all_athletes():
    assert run.judge([_record("none", 0), _record("all", 0, 2_000, taught=4_000)])["as_built"]["mean_reach"]["likely_worked"] == pytest.approx(0.2)


def test_reach_counts_true_labels_only():
    real = _record("all", 0, 4_000)
    real["tally"]["as_built"]["likely_worked"]["true"] = 1_000
    assert run.judge([_record("none", 0), real])["as_built"]["mean_reach"]["likely_worked"] == pytest.approx(0.1)


def test_a_coach_who_waits_leaves_time_for_the_others():
    many = [each for each in _seasons({**THREE, "level": 0.97, "waits": True}, 4) if len(each) > 1]
    assert any({lesson["waited"] for lesson in each} - {8} for each in many)
    alone = [lesson["waited"] for each in _seasons({**REAL, "waits": True}, 0) for lesson in each]
    assert alone and set(alone) == {8}


def test_the_values_are_the_registered_ones():
    """The cells one by one, by a fingerprint: a changed value must be a decision, with the pre-registration changed too."""
    def print_of(cells):
        return hashlib.sha256("\n".join(sorted(run_a.cell_key("", cell) for cell in cells)).encode()).hexdigest()[:12]
    prints = {option: (print_of(run.false_cells(option)), print_of(run.real_cells(option)),
                       print_of([cell for name in run.SENSITIVITY for cell in run.sensitivity_cells(option, name)])) for option in run.OPTIONS}
    assert prints == PRINTS and print_of(run.switch_cells()) == SWITCH_PRINT
    assert repeat_lesson.SIZES == {"false": 5_000, "real": 2_000, "sensitivity": 2_000, "switches": 1_000, "tiny": 2}
    assert (repeat_lesson.CHUNK, run.MOST_DRAWS, run.LIMIT, run.DELAYS) == (100, 300, 0.05, (3, 8))
    assert (season.AWAY_SHARE, season.AWAY, season.COACH, season.COLLEAGUE) == (
        0.1, {"goes_fast": (12, 6), "goes_slow": (30, 10)}, {"coach_80": 0.8, "coach_60": 0.6}, (0.2, 0.8))
    assert {job[3] for job in repeat_lesson.jobs("sensitivity", 1, 8, None, False, "snapshot_kept")} == {("snapshot",)}
    assert {job[3] for job in repeat_lesson.jobs("sensitivity", 1, 8, None, False, "trend_10")} == {()}


def test_each_split_has_its_registered_seed(tmp_path, monkeypatch):
    assert repeat_lesson.SEEDS == {"benchmark": 2026122810, "exploration": 2026122811, "holdout": 2026122812,
                                   "sensitivity": 2026122813, "tiny": 2026122814}
    args = SimpleNamespace(tiny=False, processes=1, pins={"code": None}, out=tmp_path)
    used = []
    monkeypatch.setattr(run, "run_tasks", lambda jobs, seed_parts, *_: used.append(seed_parts) or [])  # no athlete is made
    for split in ("switches", "exploration", "holdout", "sensitivity"):
        name = {"sensitivity": "trend_10"}.get(split, "")
        meta, _ = repeat_lesson.run_one(args, split, 0, 8, None if split in ("switches", "sensitivity") else 1, name)
        assert meta["master_seed"] == used[-1][0]
    assert used == [(2026122811, "switches"), (2026122811, "exploration"), (2026122812, "holdout"), (2026122813, "sensitivity")]


@pytest.fixture
def full(tmp_path, monkeypatch):
    """The commands as in a full run, but no athlete is made: what each run was asked for, and what had to be committed."""
    seen = SimpleNamespace(runs=[], committed=[], picks={"0": None, "1": "3", "2": "8"}, out=tmp_path)
    monkeypatch.setattr(repeat_lesson, "OUT", tmp_path)
    monkeypatch.setattr(repeat_lesson, "pins", lambda: {"code": ["this"]})
    monkeypatch.setattr(repeat_lesson.item8c, "require_committed", seen.committed.append)
    monkeypatch.setattr(repeat_lesson, "selected", lambda args: {"code": ["this"], "picks": seen.picks})
    monkeypatch.setattr(run, "run_tasks", lambda jobs, seed_parts, *_: seen.runs.append((seed_parts, {job[2] for job in jobs})) or [])
    return seen


def test_explore_and_confirm_take_different_registered_seeds(full):
    repeat_lesson.main(["explore", "--option", "1", "--delay", "8", "--part", "1"])
    repeat_lesson.main(["select"])
    repeat_lesson.main(["confirm", "--option", "1", "--part", "1"])
    assert full.runs == [((2026122811, "exploration"), {8}), ((2026122812, "holdout"), {3})]
    assert full.committed == ["research/sim/results/repeat_lesson/selection.json"]


def test_sensitivity_runs_at_the_delay_picked_or_at_8(full):
    repeat_lesson.main(["select"])
    for option in ("0", "1", "2"):
        full.runs.clear()
        repeat_lesson.main(["sensitivity", "--option", option])
        assert len(full.runs) == 5 and all(run == ((2026122813, "sensitivity"), {3 if option == "1" else 8}) for run in full.runs)


def test_what_a_selection_does_not_allow(full):
    repeat_lesson.main(["select"])
    with pytest.raises(SystemExit, match="made once"):
        repeat_lesson.main(["select"])
    with pytest.raises(SystemExit, match="did not hold"):
        repeat_lesson.main(["confirm", "--option", "0", "--part", "1"])
    file = full.out / "selection.json"
    file.write_text(file.read_text(encoding="utf-8").replace("this", "other"), encoding="utf-8")
    with pytest.raises(SystemExit, match="changed after the selection"):
        repeat_lesson.main(["confirm", "--option", "1", "--part", "1"])


@pytest.mark.parametrize("result,word", [("holds", "confirmed"), ("fails", "failed"), ("cannot tell", "cannot tell"), ("never given", "cannot tell")])
def test_the_word_for_a_hold_out(full, monkeypatch, result, word):
    repeat_lesson.main(["select"])
    monkeypatch.setattr(repeat_lesson, "judged", lambda *_: {"as_built": {"result": result}})
    repeat_lesson.main(["judge", "--option", "1"])
    assert json.loads((full.out / "confirmation_option1.json").read_text(encoding="utf-8"))["result"] == word


def test_a_file_must_be_committed_and_be_the_run_asked_for(full):
    args = SimpleNamespace(tiny=False, processes=1, pins={"code": ["this"]}, out=full.out)
    repeat_lesson.make("a.json", args, "exploration", 0, 8, 1)
    with pytest.raises(SystemExit, match="in full"):  # no cell in it
        repeat_lesson.load("a.json", args, "exploration", 0, 8, 1)
    assert full.committed == ["research/sim/results/repeat_lesson/a.json"]
    for other in (("holdout", 0, 8, 1), ("exploration", 1, 8, 1), ("exploration", 0, 3, 1), ("exploration", 0, 8, 2)):
        with pytest.raises(SystemExit, match="not the pre-registered run"):
            repeat_lesson.load("a.json", args, *other)


def test_a_full_run_has_the_registered_sizes():
    for option in run.OPTIONS:
        for split in ("exploration", "holdout"):
            sizes = {(job[0]["works"] == "all", job[4:]) for job in repeat_lesson.jobs(split, option, 8, 1, False)}
            assert sizes == {(False, (5_000, "taught")), (True, (2_000, "athletes"))}
        assert {job[4:] for job in repeat_lesson.jobs("sensitivity", option, 8, None, False, "trend_10")} == {(2_000, "athletes")}
    assert {job[4:] for job in repeat_lesson.jobs("switches", 0, 8, None, False)} == {(1_000, "athletes")}


def _label(athletes, true, false, given, given_false, weeks):
    return {"athletes": athletes, "true": true, "false": false, "given": given, "given_false": given_false, "weeks": weeks}


def _taught_athlete(worked, gap, overlap_counts, eligible=True):
    """One athlete's lessons on one drill, ``gap`` days apart and each looked at 5 days in, labelled by ``rules.label``."""
    lessons = [{"drill": "d", "start": i * gap, "end": i * gap, "look": i * gap + 5, "eligible": eligible, "standing": True,
                "probe": None, "worked": each, "week": 6 + 3 * i} for i, each in enumerate(worked)]
    for lesson in lessons:
        lesson["label"], lesson["behind"] = rules.label(lesson, lessons, overlap_counts)
    return lessons


def _cell_of(untaught, *groups):
    """A cell's tally from real labels: ``groups`` are (how many, what each lesson did, days between lessons[, eligible])."""
    cell = run.new_tally()
    for many, worked, gap, *eligible in groups:
        one = run.new_tally()
        run.count(one, _taught_athlete(worked, gap, True, *eligible))
        for _ in range(many):
            run.merge(cell, one)
    for _ in range(untaught):
        run.count(cell, [])
    return cell


T, F = True, False
MIXED = _cell_of(4_000, (300, (F, T, T, T), 10), (200, (T, T, T, T), 10), (300, (T, F, T), 10), (1_300, (T,), 10),
                 (200, (T,), 10, False), (1_500, (F,), 10), (1_200, (T, F), 1))  # the last two lessons are open together
NOTHING = _cell_of(4_000, (800, (F, F, F, F), 10), (2_800, (F,), 10), (200, (F,), 10, False), (1_200, (F, F), 1))
REAL_CELL = _cell_of(100, (300, (T, T, T, T), 10), (300, (T, T, T), 10), (800, (T,), 10), (500, (T, T), 1))
IMPROVED, LIKELY, REPLICATED = rules.NEEDED
WHICH = ("exploration", 3, 8, 1)  # option 3: a season there has room for the fixtures' four lessons


def _kind(cell):
    return "all" if cell["works"] == "all" else "mixed" if cell["effect"] else "nothing"


def _files(full, which=WHICH):
    """A file of real tallies that ``load`` takes, and what is needed to write a changed one."""
    args = SimpleNamespace(tiny=False, processes=1, pins={"code": ["this"]}, out=full.out)
    of = {"all": REAL_CELL, "mixed": MIXED, "nothing": NOTHING}
    records = [{"cell": job[0], "off": [], "tally": {rule: of[_kind(job[0])] for rule in run.FAULT_RULES}}
               for job in repeat_lesson.jobs(*which, False)]
    meta = {**repeat_lesson.plan(which[0], args, *which[1:]), "pins": args.pins}
    repeat_lesson.item8a._write(full.out, "good.json", meta, records)
    assert len(repeat_lesson.load("good.json", args, *which)) == len(records)
    return args, records, meta


def _refused(full, args, records, meta):
    repeat_lesson.item8a._write(full.out, "bad.json", meta, records)
    with pytest.raises(SystemExit, match="in full"):
        repeat_lesson.load("bad.json", args, *WHICH)


def _changed(tally, changes):
    return {**tally, **{key: {**tally[key], **value} if isinstance(value, dict) else value for key, value in changes.items()}}


# what ``whole`` refuses by itself, whatever the job: athletes, taught, lessons, the cap, one label, one against another
OF_THE_COUNTS = [
    ("mixed", {"taught": 4_999}),
    ("mixed", {"athletes": 4_999}),
    ("mixed", {"athletes": 1_500_001}),
    ("mixed", {"capped": 1}),
    ("mixed", {"taught": 4_950, "athletes": 60_000}),
    ("mixed", {"taught": 4_950, "athletes": 34_899, "capped": 1}),
    ("mixed", {"taught": 4_800, "athletes": 60_000, "capped": 1}),
    ("mixed", {"taught": 4_950, "athletes": 1_500_001, "capped": 1}),
    ("mixed", {"taught": 4_940, "athletes": 1_500_000, "capped": 51}),
    ("mixed", {"athletes": 9_000.0}),
    ("mixed", {"capped": -1, "taught": 5_001, "lessons": 8_301}),
    ("all", {"athletes": 1_999}),
    ("all", {"athletes": 2_001}),
    ("all", {"capped": 1}),
    ("all", {"athletes": 30_000, "taught": 1_950, "lessons": 3_950, "capped": 1}),
    ("all", {"taught": 2_001, "lessons": 4_001}),
    ("mixed", {"lessons": 8_299}),
    ("all", {REPLICATED: {"given": 1_500}}),
    ("nothing", {IMPROVED: {"false": 5_801}}),
    ("mixed", {IMPROVED: {"given_false": 2_401}}),
    ("all", {LIKELY: {"given_false": 1}}),
    ("all", {REPLICATED: {"given": 300}}),
    ("mixed", {IMPROVED: {"true": 3_500}}),
    ("nothing", {IMPROVED: {"given_false": 8_399}}),
    ("nothing", {IMPROVED: {"given": 6_999, "given_false": 6_999}}),
    ("mixed", {IMPROVED: {"given_false": 4_300}}),
    ("all", {LIKELY: {"athletes": 799, "false": 199, "given": 1_699, "given_false": 199}}),
    ("mixed", {REPLICATED: {"athletes": 600}}),
    ("mixed", {LIKELY: {"athletes": 1_599, "false": 1_399}}),
    ("mixed", {LIKELY: {"true": 202, "weeks": {"9": 202}}, REPLICATED: {"false": 601}}),
    ("mixed", {LIKELY: {"given": 2_000}, REPLICATED: {"true": 100, "weeks": {"12": 100}, "athletes": 700, "given": 1_301}}),
    ("mixed", {"lessons": 11_200, IMPROVED: {"given": 11_000, "false": 4_700, "given_false": 6_000},
               LIKELY: {"athletes": 4_801, "false": 4_601, "given": 6_101, "given_false": 5_501}}),
    ("mixed", {IMPROVED: {"false": 1_500}, LIKELY: {"athletes": 700}, REPLICATED: {"athletes": 700}}),
    ("all", {REPLICATED: {"athletes": 599, "false": -1, "given": 899, "given_false": -1}}),
    ("mixed", {REPLICATED: {"true": 199, "weeks": {"12": 199}}}),
    ("all", {REPLICATED: {"given_false": -600}}),
    ("mixed", {REPLICATED: {"athletes": 200, "false": 0}}),
    ("mixed", {REPLICATED: {"athletes": 600, "true": 0, "weeks": {}, "given": 1_000}}),
    ("mixed", {REPLICATED: {"weeks": {"12": 199}}}),
    ("mixed", {LIKELY: {"athletes": 601}}),
    ("mixed", {REPLICATED: {"given": 1_100, "given_false": 599}}),
    ("mixed", {LIKELY: {"false": 601}, REPLICATED: {"athletes": 199, "false": 0, "given_false": 0, "given": 300}}),
]
# what takes the job: the season's room and weeks, no effect, and what only holds with the overlap rule on
OF_THE_JOB = [
    ("mixed", {"lessons": 95_001}),
    ("nothing", {REPLICATED: {"athletes": 1, "false": 1}}),
    ("mixed", {LIKELY: {"given": 14_401, "given_false": 13_801}, IMPROVED: {"given": 19_401, "given_false": 14_401}, "lessons": 24_401}),
    ("mixed", {IMPROVED: {"weeks": {"4": 100, "6": 2_900, "9": 300}}}),
    ("mixed", {IMPROVED: {"weeks": {"6": 3_000, "9": 200, "53": 100}}}),
    ("all", {LIKELY: {"weeks": {"9": 599, "12": 1}}, "lessons": 3_901}),
    ("nothing", {IMPROVED: {"true": 1, "given_false": 8_399, "weeks": {"6": 1}}}),
    ("mixed", {"lessons": 91_401, IMPROVED: {"given": 91_201, "given_false": 86_201}}),
    ("mixed", {LIKELY: {"athletes": 801, "true": 201, "given": 2_101, "weeks": {"9": 200, "53": 1}}}),
    ("mixed", {REPLICATED: {"weeks": {"12": 199, "53": 1}}}),
    ("all", {LIKELY: {"weeks": {"9": 500, "6": 100}}}),
    ("all", {LIKELY: {"weeks": {"7": 1, "9": 599}}}),
    ("nothing", {REPLICATED: {"given": 801, "given_false": 801}}),
    ("mixed", {REPLICATED: {"given_false": 701}}),
    ("mixed", {LIKELY: {"false": 700}}),
]


@pytest.mark.parametrize("kind,changes", OF_THE_COUNTS)
def test_whole_refuses_these_by_itself(kind, changes):
    """Without the job: with the overlap rule on some break a job's rule too, which must not hide the rule that holds them."""
    of, size, base = {"all": (REAL_CELL, 2_000, "athletes"), "mixed": (MIXED, 5_000, "taught"), "nothing": (NOTHING, 5_000, "taught")}[kind]
    assert repeat_lesson.whole(of, size, base) and not repeat_lesson.whole(_changed(of, changes), size, base)


@pytest.mark.parametrize("kind,changes", OF_THE_COUNTS + OF_THE_JOB)
def test_a_file_with_counts_that_cannot_be_is_refused(full, kind, changes):
    """Through ``load``, with both one-fault rules' counts changed alike."""
    args, records, meta = _files(full)
    record = next(each for each in records if _kind(each["cell"]) == kind)
    bad = _changed(record["tally"]["as_built"], changes)
    record["tally"] = {rule: bad for rule in run.FAULT_RULES}
    _refused(full, args, records, meta)


# every lesson in the fixtures earned a label; this takes one athlete's away, which leaves room for the other count to lack one
_SPARE = {IMPROVED: {"athletes": 4_799, "given": 8_098}}


@pytest.mark.parametrize("kind,both,loose", [
    ("all", {}, {"lessons": 3_901}),  # not the same lessons
    # fewer with the rule off, in athletes or labels, of each kind
    ("mixed", _SPARE, {IMPROVED: {"athletes": 4_798}}), ("nothing", {}, {IMPROVED: {"given": 8_398, "given_false": 8_398}}),
    ("mixed", {REPLICATED: {"athletes": 799, "false": 599}}, {LIKELY: {"athletes": 799, "false": 599}}),
    ("all", {}, {LIKELY: {"given": 1_499}}), ("mixed", {}, {REPLICATED: {"athletes": 601, "false": 401}}),
    ("mixed", {}, {REPLICATED: {"given": 1_100}}),
    ("mixed", {}, {IMPROVED: {"true": 3_299, "weeks": {"6": 2_999, "9": 300}}}),  # fewer athletes with a true improved_after
    ("mixed", {}, {IMPROVED: {"given_false": 4_100}}),  # fewer true improved_after
    ("mixed", {}, {"athletes": 9_001}),  # not the same athletes
    ("mixed", {}, {IMPROVED: {"weeks": {"6": 2_999, "9": 301}}}),  # a first true improved_after later than as built
])
def test_the_one_fault_rule_off_cannot_give_less(full, kind, both, loose):
    args, records, meta = _files(full)
    record = next(each for each in records if _kind(each["cell"]) == kind)
    built = _changed(record["tally"]["as_built"], both)
    record["tally"] = {"as_built": built, "one_fault_off": built}
    if both:  # the change to both alone is taken
        repeat_lesson.item8a._write(full.out, "both.json", meta, records)
        repeat_lesson.load("both.json", args, *WHICH)
    record["tally"] = {"as_built": built, "one_fault_off": _changed(built, loose)}
    _refused(full, args, records, meta)


def test_a_switch_file_with_the_one_fault_rule_already_off_holds_two_identical_tallies(full):
    """Through ``load``. The second tally has the same athletes and lessons and labels the first left out, which is otherwise allowed."""
    built = _cell_of(100, (800, (T, T), 10), (100, (T,), 10, False))  # 100 taught who earned nothing
    loose = _cell_of(100, (800, (T, T), 10), (100, (T,), 10))
    args = SimpleNamespace(tiny=False, processes=1, pins={"code": ["this"]}, out=full.out)
    jobs = repeat_lesson.jobs("switches", 0, 8, None, False)
    records = [{"cell": job[0], "off": list(job[3]), "tally": {rule: built for rule in run.FAULT_RULES}} for job in jobs]
    meta = {**repeat_lesson.plan("switches", args), "pins": args.pins}
    repeat_lesson.item8a._write(full.out, "same.json", meta, records)
    assert len(repeat_lesson.load("same.json", args, "switches")) == len(jobs)
    record = records[next(i for i, job in enumerate(jobs) if job[3] == ("one_fault",))]
    record["tally"] = {"as_built": built, "one_fault_off": loose}
    repeat_lesson.item8a._write(full.out, "apart.json", meta, records)
    with pytest.raises(SystemExit, match="in full"):
        repeat_lesson.load("apart.json", args, "switches")


def test_a_switch_file_with_more_likely_worked_than_a_season_holds_is_refused(full):
    """Through ``load``. With the overlap rule off nothing else bounds it: a season of 208 sessions leaves room for 208 - 9 lessons, and
    one athlete for one likely_worked less than that."""
    built = _cell_of(100, (800, (T, T), 10), (100, (T,), 10, False))
    over = {"athletes": 1_000, "taught": 900, "lessons": 1_099, "capped": 0,
            "improved_after": _label(900, 900, 0, 1_099, 0, {"6": 900}), "likely_worked": _label(1, 1, 0, 199, 0, {"9": 1}),
            "worked_replicated": _label(0, 0, 0, 0, 0, {})}
    args = SimpleNamespace(tiny=False, processes=1, pins={"code": ["this"]}, out=full.out)
    jobs = repeat_lesson.jobs("switches", 0, 8, None, False)
    records = [{"cell": job[0], "off": list(job[3]), "tally": {rule: built for rule in run.FAULT_RULES}} for job in jobs]
    meta = {**repeat_lesson.plan("switches", args), "pins": args.pins}
    repeat_lesson.item8a._write(full.out, "within.json", meta, records)
    assert len(repeat_lesson.load("within.json", args, "switches")) == len(jobs)
    records[next(i for i, job in enumerate(jobs) if job[3] == ("overlap",))]["tally"] = {rule: over for rule in run.FAULT_RULES}
    repeat_lesson.item8a._write(full.out, "over.json", meta, records)
    with pytest.raises(SystemExit, match="in full"):
        repeat_lesson.load("over.json", args, "switches")


_GRID = {"level": 0.95, "phi": 0.6, "trend": 0.0, "trained": 1 / 3, "per_week": 2, "sessions": 208, "story": "steady", "effect": 0.1,
         "works": "all", "carry": 0.0, "behaviours": 1, "onset": 0, "link": 0.0, "together": False, "waits": False}


@pytest.mark.parametrize("cell,delay,off,seed", [  # runs that break one of the four with the overlap rule off
    ({**_GRID, "chances": 2, "lasts": 100_000, "spread": 0.0}, 3, ("overlap",), 5288831091113287),  # likely twice, never replicated
    ({**_GRID, "chances": 5, "lasts": 56, "spread": 1.0}, 3, ("overlap",), 7154836054876955),  # week 8 with the rule off, 7 as built
    ({**_GRID, "chances": 5, "phi": 0.0, "sessions": 40, "effect": 0.3, "lasts": 28, "works": "not_third", "spread": 0.0},
     8, ("overlap", "probe", "one_fault"), 4252081539185882),  # a false likely_worked beside a true worked_replicated
])
def test_what_only_holds_with_the_overlap_rule_on_is_not_asked_with_it_off(cell, delay, off, seed):
    tallies = {rule: run.new_tally() for rule in run.FAULT_RULES}
    for rule, without in zip(run.FAULT_RULES, (off, (*off, "one_fault"))):
        run.count(tallies[rule], season.athlete(random.Random(seed), cell, 3, delay, without))
    assert repeat_lesson.possible(tallies, (cell, 3, delay, off, 1, "athletes"))
    with_it_on = tuple(each for each in off if each != "overlap")
    assert not repeat_lesson.possible(tallies, (cell, 3, delay, with_it_on, 1, "athletes"))


@pytest.mark.parametrize("name", rules.NEEDED)
@pytest.mark.parametrize("key", ["athletes", "given"])
def test_no_label_is_given_less_often_with_the_one_fault_rule_off(name, key):
    """Each by itself: through ``load`` a smaller count of a stronger label also breaks what holds with the overlap rule on."""
    less = _changed(MIXED, {name: {key: MIXED[name][key] - 1}})
    assert not repeat_lesson.one_fault_agrees({"as_built": MIXED, "one_fault_off": less}, 3, ())


def test_no_fewer_athletes_have_a_true_improved_after_with_the_one_fault_rule_off():
    """With the overlap rule off, where their weeks are not compared."""
    less = _changed(MIXED, {IMPROVED: {"true": 3_299, "weeks": {"6": 2_999, "9": 300}}})
    assert repeat_lesson.one_fault_agrees({"as_built": MIXED, "one_fault_off": MIXED}, 3, ("overlap",))
    assert not repeat_lesson.one_fault_agrees({"as_built": MIXED, "one_fault_off": less}, 3, ("overlap",))


def test_how_far_the_two_one_fault_rules_must_agree():
    """Alike when the rule is off already; options 1 and 2 go on differently after a pass, so nothing holds them."""
    job = repeat_lesson.jobs(*WHICH, False)[0]
    less = {"as_built": NOTHING, "one_fault_off": _changed(NOTHING, {"lessons": 8_599})}
    alike = {"as_built": NOTHING, "one_fault_off": NOTHING}
    assert repeat_lesson.one_fault_agrees(alike, 0, ("one_fault",)) and not repeat_lesson.one_fault_agrees(less, 0, ("one_fault",))
    for option in run.OPTIONS:
        assert repeat_lesson.one_fault_agrees(less, option, job[3]) == (option in (1, 2))


def test_option_0_has_room_for_one_lesson_and_one_more_within_the_limit(full):
    """The tier is reached once: at delay 8 an athlete gets at most 2 lessons, so ``lessons`` over twice ``taught`` cannot be."""
    which = ("exploration", 0, 8, 1)
    two = {"nothing": _cell_of(4_000, (800, (F, F), 10), (4_200, (F,), 10)), "mixed": _cell_of(4_000, (800, (T, F), 10), (4_200, (T,), 10)),
           "all": _cell_of(100, (800, (T, T), 10), (1_100, (T,), 10))}
    jobs = repeat_lesson.jobs(*which, False)
    args = SimpleNamespace(tiny=False, processes=1, pins={"code": ["this"]}, out=full.out)
    records = [{"cell": job[0], "off": [], "tally": {rule: two[_kind(job[0])] for rule in run.FAULT_RULES}} for job in jobs]
    meta = {**repeat_lesson.plan(which[0], args, *which[1:]), "pins": args.pins}
    repeat_lesson.item8a._write(full.out, "two.json", meta, records)
    repeat_lesson.load("two.json", args, *which)
    more = _changed(two["nothing"], {"lessons": 10_001})
    index = next(i for i, job in enumerate(jobs) if _kind(job[0]) == "nothing")
    records[index]["tally"] = {rule: more for rule in run.FAULT_RULES}
    repeat_lesson.item8a._write(full.out, "more.json", meta, records)
    with pytest.raises(SystemExit, match="in full"):
        repeat_lesson.load("more.json", args, *which)
    job = jobs[index]
    for delay, off, tally, can in ((3, (), two["nothing"], False), (8, ("limit",), more, True), (8, ("overlap",), more, True)):
        assert repeat_lesson.of_the_job(tally, (job[0], 0, delay, off, *job[4:])) == can, (delay, off)
    # with the overlap rule off a lesson can follow every session that leaves time for it: 104 - 9 of them
    for lessons, can in ((95 * 5_000, True), (95 * 5_000 + 1, False)):
        assert repeat_lesson.of_the_job(_changed(two["nothing"], {"lessons": lessons}), (job[0], 0, 8, ("overlap",), *job[4:])) == can


def _weeks(weeks):
    return lambda tallies: tallies["as_built"][IMPROVED].update(weeks=weeks)


@pytest.mark.parametrize("spoil", [
    lambda tallies: tallies.update(extra=tallies["as_built"]),
    lambda tallies: tallies.pop("one_fault_off"),
    lambda tallies: tallies.update(as_built=[]),
    lambda tallies: tallies["as_built"].update(extra=0),
    lambda tallies: tallies["as_built"].pop("capped"),
    lambda tallies: tallies["as_built"][IMPROVED].update(extra=0),
    lambda tallies: tallies["as_built"][IMPROVED].pop("given"),
    lambda tallies: tallies["as_built"].update({IMPROVED: []}),
    _weeks([]), _weeks({"06": 3_000, "9": 300}), _weeks({"six": 3_000, "9": 300}), _weeks({"\uff16": 3_000, "9": 300}),
    _weeks({"6": 3_000, "9": 300, "12": 0}), _weeks({"6": 3_000.0, "9": 300}),
])
def test_a_tally_that_is_not_the_shape_count_writes_is_refused(full, spoil):
    args, records, meta = _files(full)
    record = next(each for each in records if _kind(each["cell"]) == "mixed")  # one with true ones, so weeks
    record["tally"] = json.loads(json.dumps(record["tally"]))
    assert repeat_lesson.shaped(record["tally"])
    spoil(record["tally"])
    assert not repeat_lesson.shaped(record["tally"])
    _refused(full, args, records, meta)


@pytest.mark.parametrize("changes", [
    {LIKELY: {"weeks": {"5": 1, "9": 199}}},  # a stronger label before the weaker one (``load`` also wants a lesson between)
    {REPLICATED: {"weeks": {"6": 1, "12": 199}}},
])
def test_the_week_rules_of_a_whole_tally(changes):
    assert not repeat_lesson.shaped([])
    assert repeat_lesson.whole(MIXED, 5_000, "taught") and not repeat_lesson.whole(_changed(MIXED, changes), 5_000, "taught")


@pytest.mark.parametrize("cap,off", [(300, ()), (1, ()), (300, ("overlap",)), (300, ("limit",)), (300, ("one_fault",))])
def test_what_the_simulator_counts_is_never_refused(monkeypatch, cap, off):
    """Real tallies through ``run_tasks``, so a later condition that refuses real output fails here. Cells where
    lessons work, so that the stronger labels are given, cells where none does, one session a week, and a cap that stops
    chunks short. Not a registered seed."""
    monkeypatch.setattr(run, "MOST_DRAWS", cap)
    every = []
    for option in run.OPTIONS:
        real = [cell for cell in run.real_cells(option) if cell["effect"] == 0.1 and cell["chances"] == 10]
        nothing = [cell for cell in run.false_cells(option)  # not all are taught in these, so a cap can bite
                   if not cell["effect"] and cell["waits"] and cell["trend"] == 0.05 and cell["chances"] == 10]
        slow = [cell for cell in run.sensitivity_cells(option, "per_week_1") if cell["effect"] == 0.1]
        mixed = [cell for cell in run.false_cells(option) if cell["effect"] and cell["works"] == "first" and cell["chances"] == 10]
        every += [(real[0], option, 8, off, 100, "athletes"), (slow[0], option, 8, off, 100, "athletes"), (mixed[0], option, 8, off, 100, "athletes"),
                  (nothing[0], option, 3, off, 100, "taught")]
    records = run.run_tasks(every, (1, "whole"), repeat_lesson.CHUNK, 1)
    assert [job[:3] for record, job in zip(records, every) if not repeat_lesson.possible(record["tally"], job)] == []
    tallies = [record["tally"]["as_built"] for record in records]
    assert sum(t["worked_replicated"]["athletes"] for t in tallies) > 0  # the rules on stronger labels were put to it
    assert any(t["capped"] for t in tallies) == (cap == 1)
    if "one_fault" not in off:  # options 1 and 2 go their own way after a pass, and some here did
        assert any(record["tally"]["as_built"] != record["tally"]["one_fault_off"] for record, job in zip(records, every) if job[1] in (1, 2))


@pytest.mark.parametrize("gap,overlap_counts,labels,false_repeats", [
    (10, True, (4, 3, 2), (0, 2, 1)),  # one after another
    (1, False, (4, 3, 2), (0, 2, 1)),  # open together, with the overlap rule off
    (1, True, (4, 0, 0), (0, 0, 0)),  # open together: no lesson earns more than improved_after
])
def test_a_cell_counted_from_real_labels_is_whole(gap, overlap_counts, labels, false_repeats):
    mixed, sound = run.new_tally(), run.new_tally()
    run.count(mixed, _taught_athlete((False, True, True, True), gap, overlap_counts))
    run.count(sound, _taught_athlete((True, True, True, True), gap, overlap_counts))
    assert tuple(sound[name]["given"] for name in rules.NEEDED) == labels
    assert tuple(mixed[name]["given_false"] - mixed[name]["false"] for name in rules.NEEDED) == false_repeats
    cell = run.new_tally()
    run.merge(cell, mixed)
    run.merge(cell, sound)
    for tally, size in ((mixed, 1), (sound, 1), (cell, 2)):
        assert repeat_lesson.whole(tally, size, "athletes")


def test_a_whole_cell_may_stop_at_the_cap():
    whole = repeat_lesson.whole
    for athletes, taught, capped in ((34_900, 4_950, 1), (1_470_000 + 100, 4_900, 49), (1_500_000, 5_000, 0), (1_500_000, 0, 50), (5_000, 5_000, 0)):
        empty = {**run.new_tally(), "athletes": athletes, "taught": taught, "lessons": taught, "capped": capped}
        assert whole(empty, 5_000, "taught"), (athletes, taught, capped)


def test_two_copies_of_a_command_cannot_make_one_file(tmp_path, monkeypatch):
    args = SimpleNamespace(tiny=True, processes=1, pins={"code": None}, out=tmp_path)
    meta = {"wall_seconds": 0}

    def second(*_):
        with pytest.raises(SystemExit, match="unfinished"):
            repeat_lesson.make("a.json", args, "switches")
        return meta, []
    monkeypatch.setattr(repeat_lesson, "run_one", second)
    repeat_lesson.make("a.json", args, "switches")
    assert [each.name for each in tmp_path.iterdir()] == ["a.json"]

    def stopped(*_):
        raise KeyboardInterrupt
    monkeypatch.setattr(repeat_lesson, "run_one", stopped)
    with pytest.raises(KeyboardInterrupt):
        repeat_lesson.make("b.json", args, "switches")
    assert [each.name for each in tmp_path.iterdir()] == ["a.json"]

    def broken(out, name, *_):
        (out / name).write_text("{", encoding="utf-8")
        raise OSError("disk full")
    monkeypatch.setattr(repeat_lesson, "run_one", lambda *_: (meta, []))
    with monkeypatch.context() as patch:
        patch.setattr(repeat_lesson.item8a, "_write", broken)
        with pytest.raises(OSError, match="disk full"):
            repeat_lesson.make("b.json", args, "switches")
    assert [each.name for each in tmp_path.iterdir()] == ["a.json"]

    def late(out, name, *_, real=repeat_lesson.item8a._write):  # a file of that name turns up while this one is written
        real(out, name, *_)
        (out / "b.json").write_text("another", encoding="utf-8")
    monkeypatch.setattr(repeat_lesson.item8a, "_write", late)
    with pytest.raises(SystemExit, match="is left in b.json.unfinished"):
        repeat_lesson.make("b.json", args, "switches")
    assert (tmp_path / "b.json").read_text(encoding="utf-8") == "another" and (tmp_path / "b.json.unfinished").exists()
    repeat_lesson.once(args, "c.json", {})
    with pytest.raises(FileExistsError):
        repeat_lesson.once(args, "c.json", {"other": 1})


def test_chunks_differ_and_options_share_their_athletes(monkeypatch):
    seen = []
    monkeypatch.setattr(season, "athlete", lambda rng, *_: seen.append(rng.random()) or [])
    for option, chunk in ((0, 0), (0, 1), (3, 0)):
        run.run_chunk((0, run.BASE, option, 8, (), (1, "seeds"), chunk, 5, "athletes"))
    assert seen[:5] == seen[10:] and len(set(seen[:10])) == 10


def test_the_one_fault_rule_is_taken_off_a_whole_season_where_a_pass_changes_the_next_lesson(monkeypatch):
    asked = []
    monkeypatch.setattr(season, "athlete", lambda rng, cell, option, delay, off: asked.append((option, off)) or [])
    for option in run.OPTIONS:
        run.run_chunk((0, run.BASE, option, 8, (), (1, "off"), 0, 1, "athletes"))
    assert [option for option, off in asked if off] == [1, 2]


def test_a_gain_lasts_as_long_as_it_says_and_faults_can_leave_together(monkeypatch):
    cell = {**REAL, "lasts": run.EIGHT_WEEKS, "step": 1.0}
    gain = [(10 + cell["lasts"], 0, 0, None)]
    assert season._shifts(gain, 65, cell, 1) != season.NONE[1] and season._shifts(gain, 66, cell, 1)[0] == season.NONE[1][0]
    made = []
    monkeypatch.setattr(season, "away", lambda *_, real=season.away: made.append(1) or real(*_))
    for together, expected in ((True, 1), (False, 3)):  # one coming and going for all three, or one each
        made.clear()
        season.athlete(random.Random(5), {**THREE, "story": "goes_fast", "together": together}, 4, 8)
        assert len(made) == expected


def test_the_coaches_are_those_of_the_series_compared():
    before = [(day * DAY, "a", [(True, 0)]) for day in range(9)] + [(9 * DAY, "b", [(True, 1)])]
    after = [(day * DAY, coach, [(False, 0), (False, 1)]) for day, coach in ((20, "a"), (22, "b"))]
    args = (before, after, 10 * DAY, 10 * DAY, 30 * DAY, 0)
    assert "SERIES_OBSERVERS_DIFFER" in rules.engine_blockers(*args, only=0)
    assert "SERIES_OBSERVERS_DIFFER" not in rules.engine_blockers(*args)


def test_the_best_baseline_session_and_the_fresh_window():
    for option in (1, 2):
        for each in _seasons({**REAL, "lasts": run.EIGHT_WEEKS}, option):
            for lesson in each:
                assert lesson["best"] == min(rules.rates(lesson["before"]))
    fresh = [each for each in _seasons({**REAL, "lasts": run.EIGHT_WEEKS}, 2) if len(each) > 1]
    assert fresh
    few = [each for each in _seasons({**REAL, "lasts": run.EIGHT_WEEKS, "chances": 2, "trained": 0.9}, 2, seeds=range(400)) if len(each) > 1]
    assert few and all(len({setting for *_, s in lesson["before"] for fault, setting in s if fault}) == 3 for each in few for lesson in each)
    for each in fresh:
        first, later = each[0], each[1]
        if first["eligible"]:  # taken back: the window opens on the session of the third fault in a row
            assert later["before"][0][0] >= first["after"][-1][0] + 1 and all(fault for fault, _ in later["before"][0][2][-1:])


def test_any_process_count_gives_the_same_records():
    jobs = [({**REAL, "lasts": run.EIGHT_WEEKS}, 1, 8, (), 7, "athletes"), ({**REAL, "behaviours": 3, "link": 0.5}, 4, 8, (), 5, "athletes"),
            ({**run.BASE, "chances": 10, "trend": 0.05}, 0, 8, (), 5, "taught")]
    one = run.run_tasks(jobs, (repeat_lesson.SEEDS["tiny"], "test"), 3, 1)
    assert one == run.run_tasks(jobs, (repeat_lesson.SEEDS["tiny"], "test"), 3, 2)
    assert [r["tally"]["as_built"]["athletes"] for r in one[:2]] == [7, 5]
    for rule in run.FAULT_RULES:  # drawn until five had a lesson: some never reach the tier
        assert one[2]["tally"][rule]["taught"] == 5 < one[2]["tally"][rule]["athletes"]


def test_the_commands_from_end_to_end(tmp_path, monkeypatch, capsys):
    def do(*words):
        repeat_lesson.main(["--tiny", "--out", str(tmp_path), *words])
    monkeypatch.setitem(repeat_lesson.SIZES, "tiny", 1)
    monkeypatch.setattr(run, "false_cells", lambda option, real=run.false_cells: real(option)[::31])
    monkeypatch.setattr(run, "real_cells", lambda option, real=run.real_cells: real(option)[::31])
    monkeypatch.setattr(run, "SWITCHED_OFF", run.SWITCHED_OFF[::12])
    do("switches")
    with pytest.raises(SystemExit, match="part"):
        do("explore", "--option", "0", "--delay", "8", "--part", "3")
    for option in run.OPTIONS:
        for delay in run.DELAYS:
            for part in range(1, repeat_lesson.PARTS[option] + 1):
                do("explore", "--option", str(option), "--delay", str(delay), "--part", str(part))
    with pytest.raises(SystemExit, match="once"):
        do("explore", "--option", "0", "--delay", "3", "--part", "1")
    monkeypatch.setattr(run, "judge", lambda records: {"as_built": {"result": "holds", "mean_reach": {"likely_worked": 0}}, "cells": len(records)})
    do("select")
    picks = json.loads((tmp_path / "selection.json").read_text(encoding="utf-8"))["picks"]
    assert set(picks) == {str(option) for option in run.OPTIONS} and all(picks.values())
    with pytest.raises(SystemExit, match="closed"):
        do("explore", "--option", "0", "--delay", "3", "--part", "1")
    with pytest.raises(SystemExit, match="missing"):
        do("judge", "--option", "1")
    for option in ("1", "4"):
        for part in range(1, repeat_lesson.PARTS[int(option)] + 1):
            do("confirm", "--option", option, "--part", str(part))
        do("judge", "--option", option)
    with pytest.raises(SystemExit, match="judged once"):
        do("judge", "--option", "1")
    monkeypatch.setattr(run, "sensitivity_cells", lambda option, name, real=run.sensitivity_cells: real(option, name)[::15])
    do("sensitivity", "--option", "4")
    assert len(list(tmp_path.glob("sensitivity_option4_*.json"))) == 8 and not list(tmp_path.glob("*.unfinished"))
    do("benchmark", "--processes", "1")
    assert "drawn for each one taught" in capsys.readouterr().out
    selection = tmp_path / "selection.json"
    text = selection.read_text(encoding="utf-8")
    selection.write_text(text.replace('"4": "3"', '"4": "8"'), encoding="utf-8")
    with pytest.raises(SystemExit, match="not what the exploration"):
        do("confirm", "--option", "4", "--part", "1")
    selection.write_text(text, encoding="utf-8")
    (tmp_path / "confirmation_option1.json").rename(tmp_path / "kept.json")
    file = tmp_path / "holdout_option1_delay3_part1.json"
    text = file.read_text(encoding="utf-8")
    file.write_text(text.replace('"code":null', '"code":["other"]'), encoding="utf-8")
    with pytest.raises(SystemExit, match="of this code"):
        do("judge", "--option", "1")
    file.write_text(text, encoding="utf-8")
    (tmp_path / "kept.json").rename(tmp_path / "confirmation_option1.json")
    assert json.loads((tmp_path / "confirmation_option1.json").read_text(encoding="utf-8"))["result"] == "confirmed"
    (tmp_path / "confirmation_option1.json").unlink()
    file = tmp_path / f"holdout_option1_delay{picks['1']}_part3.json"
    doc = json.loads(file.read_text(encoding="utf-8"))
    real = next(each for each in doc["results"] if each["cell"]["works"] == "all")["tally"]["as_built"]
    real.update(athletes=real["athletes"] + 1, capped=1)  # a cell of its own size only, never "capped"
    file.write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(SystemExit, match="in full"):
        do("judge", "--option", "1")
    real.update(athletes=real["athletes"] - 1, capped=0)
    drawn = next(each for each in doc["results"] if each["cell"]["works"] != "all")["tally"]["one_fault_off"]
    drawn["athletes"] += 1  # whole by itself, but not the same athletes as under the rule as built
    file.write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(SystemExit, match="in full"):
        do("judge", "--option", "1")
    drawn["athletes"] -= 1
    doc["results"].pop()
    file.write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(SystemExit, match="in full"):
        do("judge", "--option", "1")


def test_a_real_run_refuses_uncommitted_code_and_never_mixes_with_a_try(tmp_path, monkeypatch):
    with pytest.raises(SystemExit, match="its own --out"):
        repeat_lesson.main(["--tiny", "select"])
    with pytest.raises(SystemExit, match="its own --out"):
        repeat_lesson.main(["--out", str(tmp_path), "select"])
    monkeypatch.setattr(repeat_lesson.item8a, "_git", lambda *words: "changed")
    with pytest.raises(SystemExit, match="uncommitted"):
        repeat_lesson.main(["select"])
