"""The committed results of the registered replay agree with each other. Reads files only; no gym is made."""

import csv
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

FOLDER = Path(__file__).resolve().parent.parent / "results" / "replay"
SUMMARY = json.loads((FOLDER / "summary.json").read_text(encoding="utf-8"))
with (FOLDER / "trace.csv").open(encoding="utf-8", newline="") as f:
    TRACE = list(csv.DictReader(f))
PAGE = (FOLDER / "FINDINGS.md").read_text(encoding="utf-8")
TABLE_ROW = r"^\| (FAKE-\w+) \| (.+) \| (happened|\*\*did not happen\*\*) \| (\d+) \| (\d+) \|$"


def test_it_is_the_registered_run_and_no_alarm_was_raised():
    assert (SUMMARY["tiny"], SUMMARY["gyms"], SUMMARY["days"], SUMMARY["seeds"]) == (False, 200, 112, [2026122630, 2026122631])
    for tally, gyms in ((SUMMARY["shown_gym"], 1), (SUMMARY["other_gyms"], 200)):
        checks = {key: n for key, n in tally.items() if key.startswith("check|")}
        assert sum(checks.values()) == gyms * 112 * 12 * 5
        assert not [key for key in checks if key.endswith(("|THIN EVIDENCE", "|UNEXPLAINED SILENCE"))]


def test_the_three_files_are_as_the_run_wrote_them():
    """The SHA-256s App Overwatch gave (issue 3013, comment 8132182011), whatever line endings a checkout uses."""
    assert {name: hashlib.sha256((FOLDER / name).read_bytes().replace(b"\r\n", b"\n")).hexdigest() for name in ("summary.md", "summary.json", "trace.csv")} == {
        "summary.md": "873e3a749267eed0bdf51562ea7a04a0d24deb3bd4723d1f28bdd89bb4eafa80",
        "summary.json": "845447da8cfd6be84cda6f0dd5b0a56308dbf9b9c86e7afbd3c9145db17c577c",
        "trace.csv": "cc27a7056a43ed65ed1806e96ac397bd807dfde19ca89da0fa88142a1ae48cd5"}


def test_the_trace_adds_up_to_the_summary():
    counted = Counter(f"{word}|{r['stage']}|{r[word]}" for r in TRACE for word in ("check", "state"))
    assert dict(counted) == {key: n for key, n in SUMMARY["shown_gym"].items() if key.startswith(("check|", "state|"))}


def test_the_story_table_is_the_run_s_own():
    rows = re.findall(TABLE_ROW, PAGE, re.M)
    assert [r[0] for r in rows] == list(SUMMARY["expected"])
    for athlete, expected, here, happened, missed in rows:
        found, times = SUMMARY["expected"][athlete], SUMMARY["other_gyms"].get(f"expected|{athlete}", 0)
        assert found["expected"].split(", since ")[0] == expected and (here == "happened") == found["happened"]
        assert (int(happened), int(missed)) == (times, 200 - times)


def test_every_other_number_on_the_page_is_worked_out_here():
    """Each claim below is built from the files' numbers and must be on the page. What is left of the page has no digit."""
    shown, others = SUMMARY["shown_gym"], SUMMARY["other_gyms"]
    checks = {key: n for key, n in (Counter(shown) + Counter(others)).items() if key.startswith("check|")}
    judged = sum(n for key, n in checks.items() if not key.endswith(("|not judged", "|off by design")))
    thin, silent = (sum(n for key, n in checks.items() if key.endswith(word)) for word in ("|THIN EVIDENCE", "|UNEXPLAINED SILENCE"))
    gyms = SUMMARY["gyms"]
    happened = {athlete: others.get(f"expected|{athlete}", 0) for athlete in SUMMARY["expected"]}
    missed = gyms * len(happened) - sum(happened.values())
    assert [a for a, n in happened.items() if n < gyms] == ["FAKE-B1", "FAKE-B2", "FAKE-B3", "FAKE-B4"]
    step, no_gap, quiet = gyms * SUMMARY["days"] * len(happened), others["check|gap outcome|not judged"], others["check|suggestion|not judged"]
    cards = step - no_gap - quiet

    rows = {int(r["day"]): r for r in TRACE if (r["athlete"], r["stage"]) == ("FAKE-B4", "suggestion")}
    load = {day: float(m[1]) for day, r in rows.items() if (m := re.match(r"load ratio ([\d.]+)", r["evidence"]))}
    prior, recent = ({day: float(m[n]) for day, r in rows.items() if (m := re.search(r"energy ([\d.]+) to ([\d.]+)", r["evidence"]))} for n in (1, 2))
    high = [day for day in rows if load.get(day, 0) >= 2]
    assert high == list(range(high[0], high[-1] + 1)) and {(rows[day]["answer"], rows[day]["check"]) for day in high} == {("load_jumped", "enough on file")}
    assert {r["answer"] for day, r in rows.items() if day not in high} == {"none"}
    fall = max(round(prior[day] - recent[day], 1) for day in high)
    most = [day for day in high if round(prior[day] - recent[day], 1) == fall]
    assert most == list(range(most[0], most[-1] + 1)) and {(prior[day], recent[day]) for day in most} == {(before := prior[most[0]], after := recent[most[0]])}
    # A 7-day average of whole answers (1 to 5) that prints as 2.0 is exactly 2, and one that prints as 2.9 is within 0.05 of it.
    assert {total / n for n in range(1, 8) for total in range(n, 5 * n + 1) if f"{total / n:.1f}" == f"{after:.1f}"} == {after}
    lower = next(day for day in rows if day > most[-1] and recent[day] != after)
    # The script's two days (replay_gym.py at 83ba693d: JUMP_FROM_DAY, LATE_DROP_FROM_DAY) and, in the claims, the rule's own numbers
    # (2 times, 1.0 point, 7 days) are as they were at the run. A later change to either does not change this page.
    jump, drop = 36, 41
    (assumed,) = {min(int(r["day"]) for r in TRACE if r["stage"] == step_name and "not in force" not in r["bars"]) for step_name in ("tier", "gap outcome")}
    all_after = drop + 6
    assert all_after in most
    head, comment = SUMMARY["pins"]["head"][:8], 8132182011
    registered = (FOLDER / "PREREGISTRATION.md").read_text(encoding="utf-8")
    practice = int(re.search(r"\d+ of the (\d+) gyms missed at least one", registered)[1])
    assert dict(re.findall(r"^\| (FAKE-\w+) \| (\d+) \| .*(?:fires|day 50|disagree)", registered, re.M)).keys() == {f"FAKE-{a}" for a in ("B1", "B2", "B3", "B4", "A5")}

    claims = [
        f"From day {assumed} the replay assumes",
        f"on {SUMMARY['pins']['started_utc'][:10]}, at commit `{head}` (issue 3013, comment {comment})",
        f"No alarm, within what the counter judges: {thin} rows, in the gym shown and in the {gyms} others.",
        f"No alarm, within what the counter judges: {silent} rows, in all {gyms + 1} gyms.",
        f"judged {judged:,} of the {sum(checks.values()):,} rows.",
        f"more than {practice} other made-up gyms",
        f"Happened in, of {gyms} | Missed in, of {gyms} |",
        f'**How to read FAKE-B4 in `summary.md`.** It says: "This did NOT happen here, and in {happened["FAKE-B4"]} of the {gyms} other gyms." The {happened["FAKE-B4"]} are the gyms where the story **did** happen.',
        "## Why FAKE-B4's story did not happen",
        f"load jumps on day {jump}, and energy drops from day {drop}. The first card should be the load card (Rule 6), then the load-up, wellness-down card (Rule 7). Only the load card came, on days {high[0]} to {high[-1]}.",
        "Rule 7 needs both at once: load at least 2 times the usual week, and energy or soreness worse by at least 1.0 point.",
        f"Load was at 2 times or more on days {high[0]} to {high[-1]} only",
        f"the average energy of the last 7 days was down by about {fall} at most: from {before} to {after} on days {most[0]} to {most[-1]}.",
        f"no 7-day average of them other than exactly {after:.0f} prints as {after}. So the fall was between {before - 0.05 - after:.2f} and {before + 0.05 - after:.2f}, under the 1.0 the rule needs.",
        f"On each of those {len(high)} days it also called for the load card and not for Rule 7.",
        f"stayed at {after} until day {lower - 1} and fell further from day {lower}.",
        "gets worse by a little less than 1.0 point while load is high, and neither reaches 1.0, Rule 7 stays silent",
        f"on day {all_after} the last 7 days were all after the drop and the days before them all before it, and the fall was still about {round(prior[all_after] - recent[all_after], 1)}.",
        f"In the {gyms} other gyms, {missed} stories missed.",
        f"In {4 * gyms - cards} of the {missed}, the Rule 7 card never came.** FAKE-B1 to B4 should each get one, so {4 * gyms} in {gyms} gyms. {cards} came.",
        f'has {step:,} rows, and `summary.json` has {no_gap:,} of them as "not judged": the days with no open gap. So {step - no_gap:,} rows have one.',
        f'The suggestion step has {quiet:,} rows as "not judged"',
        f"{step - no_gap:,} - {quiet:,} = {cards}, one day for each card.",
        f"the stories of FAKE-B5 and B6 held in all {gyms}, and",
        f"In the other {missed - (4 * gyms - cards)}** the card came",
        f"On the {practice} practice gyms the misses were in FAKE-B1, B2, B3, B4 and once A5,",
        "Here they are in FAKE-B1 to B4 again, and none in A5.",
        "Rules 1 to 5, which had nothing to read here.",
    ]
    left = " ".join(re.sub(TABLE_ROW, "", PAGE, flags=re.M).split())
    for claim in claims:
        assert left.count(claim) == 1, claim
        left = left.replace(claim, " ")
    assert re.findall(r".{0,30}\d.{0,30}", left) == []
