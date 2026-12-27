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


def test_the_findings_give_the_run_s_own_numbers():
    text = (FOLDER / "FINDINGS.md").read_text(encoding="utf-8")
    rows = re.findall(r"^\| (FAKE-\w+) \| (.+) \| (happened|\*\*did not happen\*\*) \| (\d+) \| (\d+) \|$", text, re.M)
    assert [r[0] for r in rows] == list(SUMMARY["expected"])
    for athlete, expected, here, happened, missed in rows:
        found, times = SUMMARY["expected"][athlete], SUMMARY["other_gyms"].get(f"expected|{athlete}", 0)
        assert found["expected"].split(", since ")[0] == expected and (here == "happened") == found["happened"]
        assert (int(happened), int(missed)) == (times, 200 - times)
    total = Counter(SUMMARY["shown_gym"]) + Counter(SUMMARY["other_gyms"])
    checks = {key: n for key, n in total.items() if key.startswith("check|")}
    judged = sum(n for key, n in checks.items() if not key.endswith(("|not judged", "|off by design")))
    assert f"judged {judged:,} of the {sum(checks.values()):,} rows" in text
    others = SUMMARY["other_gyms"]
    open_gap, quiet = 200 * 112 * 12 - others["check|gap outcome|not judged"], others["check|suggestion|not judged"]
    assert f"{open_gap - quiet} came: {open_gap:,} rows\n  have an open gap, and {quiet:,} of those" in text
    assert f"In {800 - (open_gap - quiet)} of the {sum(int(r[4]) for r in rows)}, the Rule 7 card never came." in text


def test_why_fake_b4_missed_is_what_the_trace_shows():
    rows = [r for r in TRACE if (r["athlete"], r["stage"]) == ("FAKE-B4", "suggestion")]
    high = [r for r in rows if re.match(r"load ratio [2-9]", r["evidence"])]
    assert [int(r["day"]) for r in high] == list(range(37, 51))
    assert {(r["answer"], r["check"]) for r in high} == {("load_jumped", "enough on file")}
    assert {r["answer"] for r in rows if r not in high} == {"none"}
    energy = {int(r["day"]): [float(x) for x in r["evidence"].split("; energy ")[1].split(" to ")] for r in rows if "; energy " in r["evidence"]}
    assert all(energy[day] == [2.9, 2.0] for day in range(45, 51)) and max(energy[d][0] - energy[d][1] for d in range(37, 51)) < 0.95
    assert {energy[day][1] for day in range(44, 57)} == {2.0} and energy[57][1] < 2.0
