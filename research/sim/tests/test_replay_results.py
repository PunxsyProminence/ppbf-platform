"""The committed results of the registered replay agree with each other. Reads files only; no gym is made."""

import csv
import json
import re
from collections import Counter
from pathlib import Path

FOLDER = Path(__file__).resolve().parent.parent / "results" / "replay"
SUMMARY = json.loads((FOLDER / "summary.json").read_text(encoding="utf-8"))
with (FOLDER / "trace.csv").open(encoding="utf-8", newline="") as f:
    TRACE = list(csv.DictReader(f))


def test_it_is_the_registered_run_and_no_alarm_was_raised():
    assert (SUMMARY["tiny"], SUMMARY["gyms"], SUMMARY["days"], SUMMARY["seeds"]) == (False, 200, 112, [2026122630, 2026122631])
    for tally, gyms in ((SUMMARY["shown_gym"], 1), (SUMMARY["other_gyms"], 200)):
        checks = {key: n for key, n in tally.items() if key.startswith("check|")}
        assert sum(checks.values()) == gyms * 112 * 12 * 5
        assert not [key for key in checks if key.endswith(("|THIN EVIDENCE", "|UNEXPLAINED SILENCE"))]


def test_the_trace_adds_up_to_the_summary():
    counted = Counter(f"{word}|{r['stage']}|{r[word]}" for r in TRACE for word in ("check", "state"))
    assert dict(counted) == {key: n for key, n in SUMMARY["shown_gym"].items() if key.startswith(("check|", "state|"))}


def test_the_findings_give_the_run_s_own_numbers():
    text = (FOLDER / "FINDINGS.md").read_text(encoding="utf-8")
    rows = re.findall(r"^\| (FAKE-\w+) \| (.+) \| (happened|\*\*did not happen\*\*) \| (\d+) \| (\d+) \|$", text, re.M)
    assert [r[0] for r in rows] == list(SUMMARY["expected"])
    for athlete, expected, here, happened, missed in rows:
        found, times = SUMMARY["expected"][athlete], SUMMARY["other_gyms"].get(f"expected|{athlete}", 0)
        assert found["expected"].startswith(expected) and (here == "happened") == found["happened"]
        assert (int(happened), int(missed)) == (times, 200 - times)


def test_why_fake_b4_missed_is_what_the_trace_shows():
    rows = [r for r in TRACE if (r["athlete"], r["stage"]) == ("FAKE-B4", "suggestion")]
    high = [r for r in rows if re.match(r"load ratio [2-9]", r["evidence"])]
    assert [int(r["day"]) for r in high] == list(range(37, 51))
    assert {(r["answer"], r["check"]) for r in high} == {("load_jumped", "enough on file")}
    assert {r["answer"] for r in rows if r not in high} == {"none"}
