"""The replay itself, on development seeds only: never the two registered ones."""

import csv
import hashlib
import json
import re
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SIM_ROOT))

import replay  # noqa: E402
from ppbf_sim import replay_gym, replay_report, replay_run  # noqa: E402

SEED = 1
ROWS = replay_run.replay(replay_gym.make_gym(SEED))
PINS = {"head": "0" * 40, "parity_suite": "not run"}
ALARMS = (replay_run.THIN, replay_run.UNEXPLAINED)


def rows_of(athlete, stage, rows=ROWS):
    return [r for r in rows if (r["athlete"], r["stage"]) == (athlete, stage)]


@pytest.fixture(autouse=True)
def no_registered_gym(monkeypatch):
    """No test may make a registered gym, whatever is wrong in the code it runs."""
    for module in (replay_gym, replay_run):
        def guarded(*parts, real=module.derive_seed):
            assert parts[0] not in (2026122630, 2026122631), "a test asked for a registered gym"
            return real(*parts)
        monkeypatch.setattr(module, "derive_seed", guarded)


def test_the_guard_refuses_a_registered_gym():
    for seed in (2026122630, 2026122631):
        with pytest.raises(AssertionError, match="registered gym"):
            replay_gym.make_gym(seed)
        with pytest.raises(AssertionError, match="registered gym"):
            replay_run.gym_counts((seed, 0, ("FAKE-A1",), 1))


def test_one_row_per_day_athlete_and_stage():
    assert len(ROWS) == len({(r["day"], r["athlete"], r["stage"]) for r in ROWS}) == 112 * 12 * 5
    assert all(tuple(r) == replay_run.COLUMNS for r in ROWS)
    assert {r["check"] for r in ROWS} <= set(replay_run.CHECKS)
    assert {r["state"] for r in ROWS} == {"answers", "flags", "waits", "abstains", "quiet", "held", "not judged"}


@pytest.mark.parametrize("seed", [SEED, 2, 1019])
def test_the_counter_raises_no_alarm(seed):
    rows = ROWS if seed == SEED else replay_run.replay(replay_gym.make_gym(seed))
    assert [r for r in rows if r["check"] in ALARMS] == []


def test_each_script_shows_what_was_written_down_on_the_development_seed():
    assert {a: e["happened"] for a, e in replay_run.expectations(ROWS).items()} == dict.fromkeys(replay_gym.ATHLETES, True)


def test_the_replay_shows_what_the_work_item_asks_for():
    tiers = [r["answer"] for r in rows_of("FAKE-A1", "tier")]
    assert tiers[:14] == [replay_run.NO_BAR_YET] * 14 and tiers.index("pattern") < tiers.index("established")
    cards = [r["answer"] for r in rows_of("FAKE-B4", "suggestion")]
    assert cards.index("load_jumped") < cards.index("load_up_wellness_down")
    assert any(x.startswith("disputed") for r in rows_of("FAKE-A3", "tier") for x in r["reasons"])
    assert {r["answer"] for r in ROWS if r["stage"] == "lesson"} == {"none"}


def cut(gym, keep):
    """The gym with only the records of the days ``keep`` accepts."""
    return {**gym, "taps": [t for t in gym["taps"] if keep(t["day"])],
            "sessions": {a: [s for s in found if keep(s["day"])] for a, found in gym["sessions"].items()},
            "check_ins": {a: {d: c for d, c in found.items() if keep(d)} for a, found in gym["check_ins"].items()}}


@pytest.mark.parametrize("last", [17, 36, 38, 39, 40, 41, 45, 50, 51, 52, 57])
def test_a_day_never_reads_later_records(last):
    gym = {**cut(replay_gym.make_gym(SEED), lambda day: day <= last), "days": last}
    assert replay_run.replay(gym) == [r for r in ROWS if r["day"] <= last]


def test_a_day_reads_its_own_records():
    # Day 38 is a Wednesday in the jump, with taps, sessions and some check-ins.
    whole = replay_gym.make_gym(SEED)
    assert any(found.get(38) for found in whole["check_ins"].values())
    for part, stage in (("taps", "tier"), ("sessions", "suggestion"), ("check_ins", "suggestion")):
        less = {**whole, part: cut(whole, lambda day: day != 38)[part], "days": 38}
        there = [r["evidence"] for r in ROWS if r["day"] == 38 and r["stage"] == stage]
        assert [r["evidence"] for r in replay_run.replay(less) if r["day"] == 38 and r["stage"] == stage] != there


def test_the_review_point_is_the_end_of_that_day_on_the_gyms_clock():
    assert replay_run.review_point(1) == "2027-01-05T04:59:59.999Z"
    assert replay_run.review_point(70) == "2027-03-15T03:59:59.999Z"  # the clock changed that morning


def test_the_work_starts_three_days_after_the_card():
    waiting = [r["day"] for r in rows_of("FAKE-B2", "gap outcome") if "NOT_DELIVERED" in r["reasons"]]
    card = next(r["day"] for r in rows_of("FAKE-B2", "suggestion") if r["answer"] == "load_up_wellness_down")
    assert waiting == [card, card + 1, card + 2]
    told = next(r["evidence"] for r in rows_of("FAKE-B2", "gap outcome") if r["day"] == card)
    assert told.startswith(f"confirmed day {card}; work from day {card + 3}; ")


def test_a_change_is_a_different_answer_from_the_day_before():
    for athlete in replay_gym.ATHLETES:
        for stage in replay_run.STAGES:
            answers = [r["answer"] for r in rows_of(athlete, stage)]
            assert [r["changed"] for r in rows_of(athlete, stage)] == [False, *(a != b for a, b in zip(answers, answers[1:]))]


def test_the_counts_are_the_rows():
    tally = replay_run.count(ROWS)
    assert sum(n for key, n in tally.items() if key.startswith("check|")) == len(ROWS)
    assert tally["reason|tier|no_pattern_bar_in_force"] == 14 * 12
    assert not [key for key in tally if key.endswith(("|recovery gap already open", "|no gap", "|LESSON_BAR_HELD"))]
    assert "changed|lesson" not in tally


NO_CARD = {"suggestion": {"answer": "none", "state": "quiet"}}


@pytest.mark.parametrize(("athlete", "edits"), [
    ("FAKE-A1", {"tier": {"answer": "pattern"}}), ("FAKE-A1", {"ladder": {"answer": "not counted"}}),
    ("FAKE-A2", {"tier": {"answer": "emerging"}}),
    ("FAKE-A3", {"tier": {"answer": "emerging"}}), ("FAKE-A3", {"tier": {"reasons": []}}),
    ("FAKE-A4", {"tier": {"answer": "none"}}), ("FAKE-A4", {"tier": {"answer": "emerging"}}),
    ("FAKE-A5", {"tier": {"answer": "none"}}), ("FAKE-A5", {"tier": {"answer": "emerging"}}),
    ("FAKE-B1", NO_CARD), ("FAKE-B1", {"gap outcome": {"answer": "unassessed"}}),
    ("FAKE-B2", NO_CARD), ("FAKE-B2", {"gap outcome": {"answer": "improvement_supported"}}),
    ("FAKE-B3", NO_CARD), ("FAKE-B3", {"gap outcome": {"reasons": []}}),
    ("FAKE-B4", NO_CARD), ("FAKE-B4", {"gap outcome": {"answer": "improvement_supported"}}),
    ("FAKE-B4", {"suggestion": {"answer": "load_up_wellness_down"}}),
    ("FAKE-B5", {"suggestion": {"state": "flags"}}), ("FAKE-B5", {"suggestion": {"state": "waits"}}),
    ("FAKE-B6", {"suggestion": {"state": "flags"}}), ("FAKE-B6", {"suggestion": {"state": "abstains"}}),
    ("FAKE-N1", {"tier": {"state": "answers"}}), ("FAKE-N1", {"suggestion": {"state": "quiet"}}),
    ("FAKE-N1", {"ladder": {"state": "answers"}}), ("FAKE-N1", {"gap outcome": {"answer": "unassessed"}}),
])
def test_an_expectation_that_fails_is_reported(athlete, edits):
    rows = [{**r, **edits.get(r["stage"], {})} if r["athlete"] == athlete else r for r in ROWS]
    assert [a for a, e in replay_run.expectations(rows).items() if not e["happened"]] == [athlete]


@pytest.mark.parametrize(("athlete", "day"), [("FAKE-A4", replay_gym.FADE_FROM_DAY), ("FAKE-A5", replay_gym.THIRD_COACH_FROM_DAY)])
def test_a_tier_on_the_day_itself_is_not_before_it(athlete, day):
    only = [{**r, "answer": "emerging" if r["day"] == day else "none"} if (r["athlete"], r["stage"]) == (athlete, "tier") else r for r in ROWS]
    assert not replay_run.expectations(only)[athlete]["happened"]
    if athlete == "FAKE-A5":
        both = [{**r, "answer": "emerging"} if (r["athlete"], r["stage"], r["day"]) == (athlete, "tier", day) else r for r in ROWS]
        assert not replay_run.expectations(both)[athlete]["happened"]


def test_an_answer_on_too_little_raises_the_alarm(monkeypatch):
    real = replay_run.evaluate_pattern_tiers

    def eager(*args, **kwargs):
        answer = real(*args, **kwargs)
        return {**answer, "tier": answer["tier"] or "emerging"}

    monkeypatch.setattr(replay_run, "evaluate_pattern_tiers", eager)
    monkeypatch.setattr(replay_run, "read_load_jumps", lambda loads, _: [
        {"athlete_id": a, "acute_load": 9.0, "usual_weekly_load": 1.0, "ratio": 9.0, "prior_weeks_with_load": 3, "rest_weeks_marked": 0,
         "back_from_rest": False} for a in dict.fromkeys(r["athlete_id"] for r in loads)])
    rows = replay_run.replay(replay_gym.make_gym(SEED, ("FAKE-A2", "FAKE-B6"), 30))
    assert {(r["athlete"], r["stage"]) for r in rows if r["check"] == replay_run.THIN} >= {("FAKE-A2", "tier"), ("FAKE-B6", "suggestion")}


def test_a_card_or_a_verdict_the_counter_does_not_support_raises_the_alarm(monkeypatch):
    real_rules, real_gap, real_states = replay_run.derive_suggestions, replay_run.gap_outcome.assess_gap_outcome, replay_run.ladder.ladder_states
    gym = replay_gym.make_gym(SEED, ("FAKE-B1",))

    def thin(rows):
        return {(r["stage"], r["answer"]) for r in rows if r["check"] == replay_run.THIN}

    monkeypatch.setattr(replay_run, "derive_suggestions", lambda arg: real_rules({**arg, "openGapTypes": {}}))
    assert ("suggestion", "load_up_wellness_down") in thin(replay_run.replay(gym))  # a card although the gap is open
    monkeypatch.setattr(replay_run, "derive_suggestions", lambda arg: real_rules({**arg, "wellnessDeclines": []}))
    assert thin(replay_run.replay(gym)) == {("suggestion", "load_jumped")}  # the wrong card
    monkeypatch.setattr(replay_run, "derive_suggestions", real_rules)
    monkeypatch.setattr(replay_run.gap_outcome, "assess_gap_outcome", lambda *a: {**real_gap(*a), "outcome": "improvement_supported"})
    assert thin(replay_run.replay(gym)) == {("gap outcome", "improvement_supported")}
    monkeypatch.setattr(replay_run.ladder, "ladder_states", lambda *a: [{**s, "counted": True} for s in real_states(*a)])
    rows = replay_run.replay(replay_gym.make_gym(SEED, ("FAKE-A2",)))
    assert thin(rows) == {("ladder", "counted")}


def test_a_silence_with_enough_on_file_raises_the_alarm(monkeypatch):
    real_tiers, real_gap = replay_run.evaluate_pattern_tiers, replay_run.gap_outcome.assess_gap_outcome
    monkeypatch.setattr(replay_run, "evaluate_pattern_tiers", lambda *a, **k: {**real_tiers(*a, **k), "tier": None})
    monkeypatch.setattr(replay_run.gap_outcome, "assess_gap_outcome", lambda *a: {**real_gap(*a), "outcome": "unassessed"})
    rows = replay_run.replay(replay_gym.make_gym(SEED))
    assert {r["stage"] for r in rows if r["check"] == replay_run.UNEXPLAINED} == {"tier", "ladder", "gap outcome"}
    monkeypatch.setattr(replay_run, "derive_suggestions", lambda _: [])
    rows = replay_run.replay(replay_gym.make_gym(SEED, ("FAKE-B1",)))
    assert "suggestion" in {r["stage"] for r in rows if r["check"] == replay_run.UNEXPLAINED}


def test_every_code_path_and_audit_code_is_real():
    app = SIM_ROOT.parent.parent / "apps" / "web" / "src" / "server" / "pilot"
    audit = (SIM_ROOT.parent.parent / "docs" / "current" / "SHADOW_INTEGRATION_AUDIT_2026-12-24.md").read_text(encoding="utf-8")
    for _, joined, code in replay_run.STAGES.values():
        for place in code.split("; "):
            name, function = place.split(" ")
            assert re.search(rf"\b{function}\b", (app / name).read_text(encoding="utf-8"))
        for sia in re.findall(r"SIA-\d+", joined):
            assert f"**{sia}, " in audit
            assert not re.search(rf"Closes {sia}\..*Since decided and built", audit)  # the audit's own word that it is settled
    closed = (app / "shadowChainWiring.test.ts").read_text(encoding="utf-8")  # main's own list of what has been joined since the audit
    assert not [sia for _, joined, _ in replay_run.STAGES.values() for sia in re.findall(r"SIA-\d+", joined) if f"describe('{sia}: " in closed or f"test('{sia}: " in closed]
    # "the nightly save judges no lesson yet": only the evaluator's judging calls the engine, only the evaluator the judging, and only the nightly save the evaluator
    assert "const [nightly, evaluator] = ['src/server/pilot/knowledgeLadderSweep.ts', 'src/server/pilot/lessonEvaluator.ts'];" in closed
    assert "naming(SERVER, 'saveLessons')).toEqual([nightly, evaluator]);" in closed and "naming(SERVER, 'evaluateLessons')).toEqual([evaluator]);" in closed
    assert "naming(SERVER, 'judgeLessons')).toEqual([evaluator, 'src/server/pilot/lessonJudgement.ts']);" in closed
    assert "const judging = 'src/server/pilot/lessonJudgement.ts';" in closed
    assert "naming(SERVER, 'evaluateValidatedAthleteLesson')).toEqual([judging, 'src/server/pilot/patterns/index.ts', 'src/server/pilot/patterns/lessons.ts']);" in closed


def test_the_page_uses_no_raw_code_and_claims_no_cause():
    many = replay.many_gyms(SEED, 3, replay_gym.ATHLETES, replay_gym.DAYS, 1)
    page = replay_report.summary_page({"gyms": 3, "seeds": [SEED, SEED], "days": 112, "pins": PINS}, ROWS, many)
    told = page.split("## Where each step comes from")[0]
    assert set(re.findall(r"\b[A-Z]+(?:_[A-Z0-9]+)+", told)) == {"SHADOW_INTEGRATION_AUDIT_2026"}
    assert "it helped" not in page and "no pattern (coaches disagree on a chance" in told
    judged = sum(r["check"] not in (replay_run.BY_DESIGN, replay_run.NOT_JUDGED) for r in ROWS)
    judged += sum(n for key, n in many.items() if key.startswith("check|") and key.split("|")[2] not in (replay_run.BY_DESIGN, replay_run.NOT_JUDGED))
    assert f"(`ppbf_sim/replay_check.py`) judged {judged} of the {4 * len(ROWS)} rows. The rest it did not judge: the lesson step is off, the athlete has no gap to follow, or a recovery gap is open." in page
    assert {r["check"] for r in ROWS if r["stage"] == "suggestion" and r["state"] == "quiet" and r["reasons"]} == {replay_run.NOT_JUDGED}


def test_the_board_shows_a_waiting_card_until_the_ratings_are_in():
    waits = [r for r in rows_of("FAKE-B6", "suggestion") if r["state"] == "waits"]
    assert waits and all(r["answer"] == "waiting on data" and r["reasons"][0].startswith("Ratings for") for r in waits)


def test_the_command_writes_a_labelled_page_a_summary_and_a_trace(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(replay, "pins", lambda: PINS)
    with pytest.raises(SystemExit):
        replay.main(["--tiny", "--processes", "0"])
    monkeypatch.setattr(replay, "OUT", tmp_path / "registered")
    monkeypatch.setattr(replay.tempfile, "mkdtemp", lambda prefix: str(tmp_path / prefix))
    replay.main(["--tiny", "--processes", "1"])
    out = tmp_path / "replay-tiny-"
    page = (out / "summary.md").read_text(encoding="utf-8")
    assert page.isascii() and page in capsys.readouterr().out
    assert page.count(replay_report.LABEL) == 2 and "**No.**" in page
    summary = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert summary["label"] == replay_report.LABEL and summary["seeds"] == [replay.CHECK_SEED] * 2
    with (out / "trace.csv").open(encoding="utf-8", newline="") as f:
        trace = list(csv.DictReader(f))
    assert len(trace) == 42 * 3 * 5
    assert (trace[0]["previous_answer"], trace[0]["changed"], trace[0]["reasons"]) == ("none yet", "no", "no_pattern_bar_in_force")
    held, checks, gap = "lesson bar held, not in force", "pattern and coach-check bars", "gap-outcome bar"
    assert {(int(r["day"]) >= 15, r["stage"], r["bars"]) for r in trace} == {
        *((late, stage, f"{bar} {'assumed ratified' if late else 'not in force'}") for late in (False, True)
          for stage, bar in (("tier", checks), ("ladder", checks), ("gap outcome", gap))),
        *((late, stage, words) for late in (False, True) for stage, words in (("lesson", held), ("suggestion", "uses no bar")))}
    assert "three approved bars: fault pattern, coach check and gap outcome. The lesson bar stays held." in replay_report.LABEL
    shown = replay_run.count(replay_run.replay(replay_gym.make_gym(replay.CHECK_SEED, *list(replay.TINY.values())[:2])))
    assert summary["shown_gym"] == shown != summary["other_gyms"]
    assert not replay.OUT.exists()
    assert "**Small check only:**" in page and summary["other_gyms"] == replay.many_gyms(replay.CHECK_SEED, 2, *list(replay.TINY.values())[:2], 1)


def page(rows, many=None, gyms=2):
    return replay_report.summary_page({"gyms": gyms, "seeds": [1, 1], "days": 112, "pins": PINS}, rows, many or replay_run.count(ROWS))


NEVER, SILENT = "than the rules ask for? **", "called for an answer? **"


def test_the_page_says_yes_when_an_alarm_is_raised_here_or_in_another_gym():
    assert NEVER + "No.**" in page(ROWS) and SILENT + "No.**" in page(ROWS)
    for word, line, other in ((replay_run.THIN, NEVER, SILENT), (replay_run.UNEXPLAINED, SILENT, NEVER)):
        bad = [{**ROWS[0], "check": word}, *ROWS[1:]]
        for text in (page(bad), page(ROWS, replay_run.count(bad))):
            assert line + "YES, on 1 rows.**" in text and other + "No.**" in text


def test_the_page_tells_a_miss_and_how_often_it_happened():
    missed = [{**r, "answer": "pattern"} if (r["athlete"], r["stage"], r["answer"]) == ("FAKE-A1", "tier", "established") else r for r in ROWS]
    text = page(missed, {**replay_run.count(ROWS), "expected|FAKE-A1": 7}, 9)
    assert text.count("**This did NOT happen** here, and in 7 of the 9 other gyms.") == 1
    assert text.count("**This happened** here, and in 1 of the 9 other gyms.") == 11
    assert replay_run.count(missed)["expected|FAKE-A1"] == 0 and replay_run.count(ROWS)["expected|FAKE-A1"] == 1


def test_the_page_tells_the_stories_in_the_apps_words():
    text = page(ROWS)
    for words, stage, answer in (("energy check-ins were higher after, and both checks met their bar", "gap outcome", "improvement_supported"),
                                 ("no improvement shown", "gap outcome", "no_improvement_shown"),
                                 ("card: load jumped", "suggestion", "load_jumped"),
                                 ("card: load up, wellness down", "suggestion", "load_up_wellness_down")):
        days = [r["day"] for r in ROWS if (r["stage"], r["answer"], r["changed"]) == (stage, answer, True)]
        assert days and all(f"day {day} {words}" in text for day in days)


def test_the_page_says_when_the_two_checks_disagree():
    """The gap card has its own words for it (GapResults.tsx), and the answer code is the same."""
    both = [{**r, "answer": "no_improvement_shown", "state": "answers", "reasons": ["SCD_TESTS_DISAGREE"] if r["day"] == 112 else []}
            if (r["athlete"], r["stage"]) == ("FAKE-B1", "gap outcome") and r["day"] >= 110 else r for r in ROWS]
    story = page(both).split("**FAKE-B1**")[1].split("- Expected")[0]
    assert "day 110 no improvement shown by these readings, then day 112 no improvement claimed, the two checks disagree." in story
    assert "Small check only" not in page(ROWS)
    card = (SIM_ROOT.parent.parent / "apps" / "web" / "components" / "GapResults.tsx").read_text(encoding="utf-8")
    assert "No improvement claimed. The two checks disagree." in card and "No improvement shown by these readings." in card


def test_a_silence_is_explained_by_the_reasons_of_most_days():
    a5 = [r for r in rows_of("FAKE-A5", "tier") if r["day"] >= 50]
    assert sum(r["reasons"] == ["no calibrated coach pair"] for r in a5) > 20 and sum("held" in r["reasons"][0] for r in a5) > 20
    story = next(x for x in page(ROWS).split("**FAKE-A5**")[1].splitlines() if x.startswith("- Fault pattern"))
    silence = story.split("day 50 ")[1]
    b5 = rows_of("FAKE-B5", "suggestion")
    unknown = sum(bool(r["reasons"]) for r in b5)
    assert 1 < unknown < 112 - unknown
    assert (f"- Suggestion: day 1 no card (load did not jump, {112 - unknown} days; load cannot be compared, {unknown} days)."
            in page(ROWS).split("**FAKE-B5**")[1])
    # Two codes with the same words on one day are one day.
    row = {"day": 1, "answer": "none", "state": "abstains", "reasons": ["no_pattern_bar_in_force", "PATTERN_BAR_NOT_IN_FORCE", "span"]}
    assert replay_report._story([row], "tier") == "- Fault pattern: day 1 no pattern (no bar in force, 1 day; too short a time, 1 day)."
    assert replay_report._story([{**row, "reasons": ["sessions", "span", "contexts"]}], "tier").count(", 1 day") == 2
    assert "gives up to two of the most common reasons, and on how many days of that stretch each applied." in page(ROWS)
    assert "but after trying the code on more than 120 other made-up gyms. So it is not a blind prediction.\n" in page(ROWS)
    assert replay_report.REASON_WORDS["held"] in silence and replay_report.REASON_WORDS["no calibrated coach pair"] in silence


def test_no_bar_in_force_is_not_told_as_no_pattern():
    text = page(ROWS)
    for athlete in replay_gym.ATHLETES:
        for stage in ("tier", "ladder"):
            told = {r["answer"] for r in rows_of(athlete, stage)[:14]}, {r["answer"] for r in rows_of(athlete, stage)[14:]}
            assert told[0] == {"not judged: no bar in force"} and not told[0] & told[1]
        line = replay_report._story(rows_of(athlete, "tier"), "tier")
        assert line.startswith("- Fault pattern: day 1 not judged: no bar in force, then day 15 ") and "no bar in force" not in line.split("day 15 ")[1]
        assert line in text or not athlete.startswith(("FAKE-A", "FAKE-N"))
    assert replay_report._story(rows_of("FAKE-N1", "tier"), "tier").startswith("- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (")


def test_the_page_word_for_word_where_a_swap_would_mislead():
    words, text = replay_report.REASON_WORDS, page(ROWS, {**replay_run.count(ROWS), "check|tier|enough on file": 98765})
    assert "earlier" in words["TOO_FEW_BASELINE_POINTS"] and "after the start day" in words["TOO_FEW_AFTER_POINTS"]
    assert "soreness, not energy" in words["TARGET_MEASURE_NOT_IN_TRIGGER"] and "An open recovery gap keeps the two load cards (Rules 6 and 7) quiet, whatever the records say. On days 1 to 14 the app judges no pattern, because no bar is in force. The counter agrees" in text
    assert "- ladder: the nightly save and the card on the knowledge page are built, each behind a switch that is off by default.\n" in text
    assert "- lesson: held: a lesson bar is approved in code, but it is not in force, so the nightly save judges no lesson yet (SIA-04, SIA-22 in `docs/current/" in text
    assert " A missing \"waiting on data\" card would not count as an alarm either. " in text
    assert "\nA fault pattern is worked out at the end of a day; a coach can first see it the next morning.\n" in text
    assert "disagree" in words["disputed"] and "has not passed" in words["held"]
    assert "**What it does not check:** in the before-and-after step it only counts the check-ins, 5 on each side." in text
    assert "## Left out of this gym" in text and all(f"- {line}\n" in text for line in replay_gym.LEFT_OUT)
    shown, others = text.split("The gym shown:")[1].split("other gyms together:")
    assert "98765" not in shown and "98765" in others.split("## Why")[0]
    waits = [r for r in ROWS if r["answer"] == "waiting on data"]
    assert waits and "card waiting on data, cannot be confirmed (" in text


def test_a_waiting_card_is_right_only_if_a_rating_is_missing(monkeypatch):
    monkeypatch.setattr(replay_run.replay_check, "suggestion", lambda *a: {"card": None, "why": ["no session this week"]})
    waits = [r for r in replay_run.replay(replay_gym.make_gym(SEED, ("FAKE-B6",))) if r["answer"] == "waiting on data"]
    assert waits and {r["check"] for r in waits} == {replay_run.UNEXPLAINED}


def test_the_command_refuses_uncommitted_code_or_preregistration(monkeypatch):
    asked = []
    monkeypatch.setattr(replay.item8a, "pins", lambda: PINS)
    monkeypatch.setattr(replay.item8a, "_git", lambda *a: asked.append(a) or " M x")
    with pytest.raises(SystemExit):
        replay.main(["--tiny"])
    assert asked[0][3:] == ("research/sim/replay.py", "research/sim/results/replay/PREREGISTRATION.md")


def test_the_many_gyms_are_different_gyms_added_up():
    small = ("FAKE-A1", "FAKE-B1"), 45
    each = [replay_run.gym_counts((3, number, *small)) for number in range(3)]
    assert each[0] != each[1] and each[1] != each[2]
    assert replay.many_gyms(3, 3, *small, 1) == {key: sum(e.get(key, 0) for e in each) for key in set().union(*each)}


def test_the_evidence_of_some_rows_by_hand():
    def row(day, athlete, stage):
        return next(r for r in rows_of(athlete, stage) if r["day"] == day)

    first = row(1, "FAKE-A1", "tier")
    assert (first["date"], first["state"], first["reasons"], first["bars"]) == ("2027-01-04", "not judged", ["no_pattern_bar_in_force"], "pattern and coach-check bars not in force")
    first = row(1, "FAKE-A1", "ladder")
    assert (first["state"], first["reasons"]) == ("not judged", ["no_pattern_bar_in_force"])
    assert row(112, "FAKE-B1", "suggestion")["reasons"] == ["recovery gap already open"]
    empty, saved = row(36, "FAKE-N1", "ladder"), row(36, "FAKE-A1", "ladder")
    assert (empty["reasons"], empty["evidence"]) == (["no snapshot"], "snapshot none; no_readings")
    assert re.fullmatch(r"snapshot \d+; (written|unchanged)", saved["evidence"])
    # FAKE-B5 rates every session: this week's load over the usual week's, from the made-up sessions.
    b5 = [(s["day"], s["rpe"] * s["minutes"]) for s in replay_gym.make_gym(SEED)["sessions"]["FAKE-B5"]]
    now, usual = (sum(load for d, load in b5 if low < d <= high) for low, high in ((29, 36), (1, 29)))
    assert row(36, "FAKE-B5", "suggestion")["evidence"].startswith(f"load ratio {now * 4 / usual:.2f}; ") and now * 4 % usual
    few = row(36, "FAKE-A2", "tier")  # two chances on each of two Mondays, 14 days apart, coach 1 only
    assert few["evidence"].startswith("sessions 2; chances 4; ") and "; days 14; coaches 1; " in few["evidence"]
    assert (few["reasons"], few["joined_in_app"], few["bars"]) == (["sessions", "coded_chances"], "yes", "pattern and coach-check bars assumed ratified")
    assert row(36, "FAKE-A3", "tier")["reasons"][0] == "disputed 5"  # Fridays: days 5, 12, 19, 26 and 33
    assert row(36, "FAKE-A3", "lesson")["evidence"] == "sessions 5; last session 1 of 2 readings show the fault"
    for day in (54, 71):  # by hand from the taps: before and after FAKE-A4's fault stops
        taps = [t for t in replay_gym.make_gym(SEED)["taps"] if t["athlete_id"] == "FAKE-A4" and t["day"] <= day]
        last = [t["polarity"] == "occurrence" for t in taps if t["day"] == max(t["day"] for t in taps)]
        assert row(day, "FAKE-A4", "lesson")["evidence"] == f"sessions {len({t['day'] for t in taps})}; last session {sum(last)} of {len(last)} readings show the fault"
        assert sum(last) * 2 != len(last)
    assert row(36, "FAKE-A4", "lesson")["check"] == replay_run.BY_DESIGN
    assert replay_run.count(ROWS)["reason|suggestion|Ratings for this week"] > 0
    assert row(36, "FAKE-N1", "lesson")["evidence"] == "" and row(36, "FAKE-B1", "gap outcome")["joined_in_app"] == "yes"
    assert row(50, "FAKE-A5", "tier")["reasons"][0] == "held 1"
    card = row(40, "FAKE-B1", "suggestion")["evidence"].split("; energy ")[1].split(" to ")
    assert float(card[0]) - float(card[1]) >= 1  # before, then now
    assert row(51, "FAKE-B1", "gap outcome")["evidence"].endswith("before [3, 3, 3, 2, 2]; after [5, 5, 5, 5, 5]")


def test_the_trace_keeps_every_reason_of_a_row(tmp_path):
    meta = {"gyms": 1, "seeds": [1, 1], "days": 112, "pins": PINS}
    replay_report.write_results(tmp_path, meta, rows_of("FAKE-A2", "tier") + rows_of("FAKE-A2", "suggestion") + rows_of("FAKE-A2", "gap outcome")
                                + rows_of("FAKE-A2", "ladder"), replay_run.count(ROWS))
    with (tmp_path / "trace.csv").open(encoding="utf-8", newline="") as f:
        assert [r["reasons"] for r in csv.DictReader(f)][35] == "sessions; coded_chances"  # day 36


def test_the_count_does_not_depend_on_the_number_of_processes():
    small = (3, 2, ("FAKE-A1", "FAKE-B1"), 20)
    assert replay.many_gyms(*small, 1) == replay.many_gyms(*small, 2)


def test_each_gym_has_the_seed_the_preregistration_gives_it():
    small = ("FAKE-A1", "FAKE-B1"), 45
    for number in (0, 7):
        seed = int.from_bytes(hashlib.sha256(f"3|gym|{number}".encode()).digest()[:8], "big")
        assert replay_run.gym_counts((3, number, *small)) == replay_run.count(replay_run.replay(replay_gym.make_gym(seed, *small)))


def test_the_full_command_shows_one_seed_and_counts_the_other(monkeypatch):
    asked = []  # every step is a stand-in, so no registered gym is made here
    monkeypatch.setattr(replay, "pins", lambda: PINS)
    monkeypatch.setattr(replay_gym, "make_gym", lambda *a: asked.append(("shown", *a)))
    monkeypatch.setattr(replay_run, "replay", lambda gym: [])
    monkeypatch.setattr(replay, "many_gyms", lambda *a: asked.append(("counted", *a)) or {})
    monkeypatch.setattr(replay_report, "write_results", lambda out, meta, *a: asked.append((out, meta["seeds"], meta["gyms"])) or "")
    replay.main(["--processes", "1"])
    whole = (replay_gym.ATHLETES, 112)
    assert asked == [("shown", 2026122630, *whole), ("counted", 2026122631, 200, *whole, 1), (replay.OUT, [2026122630, 2026122631], 200)]


def test_the_benchmark_uses_the_check_seed(monkeypatch):
    asked = []
    monkeypatch.setattr(replay, "pins", lambda: PINS)
    monkeypatch.setattr(replay, "many_gyms", lambda *a: asked.append(a) or {})
    replay.main(["benchmark", "--processes", "3"])
    assert asked == [(2026122699, 6, replay_gym.ATHLETES, 112, 3)]


def test_the_registered_seeds_are_the_ones_written_down():
    text = (SIM_ROOT / "results" / "replay" / "PREREGISTRATION.md").read_text(encoding="utf-8")
    for value in (replay.SHOWN_SEED, replay.MANY_SEED, replay.CHECK_SEED, replay.GYMS):
        assert f"`{value}`" in text
    for athlete, found in replay_run.expectations(ROWS).items():
        assert f"| {athlete} | {replay_gym.STORIES[athlete]} | {found['expected']} |" in text
