"""The replay's three result files: trace.csv, summary.json and the page the owner reads, summary.md."""

from __future__ import annotations

import csv
import json
from collections import Counter
from itertools import groupby
from pathlib import Path

from . import replay_gym, replay_run

LABEL = (f"Made-up gym, made-up records. From day {replay_gym.BARS_FROM_DAY} the replay ASSUMES that an admin has ratified "
         "three approved bars: fault pattern, coach check and gap outcome. The lesson bar stays held. It says nothing about any real gym or athlete.")
TIER_WORDS = {replay_run.NO_BAR_YET: replay_run.NO_BAR_YET, "none": "no pattern", "emerging": "emerging pattern", "pattern": "pattern", "established": "established pattern"}
CARD_WORDS = {"none": "no card", "waiting on data": "card waiting on data, cannot be confirmed", "load_jumped": "card: load jumped", "load_up_wellness_down": "card: load up, wellness down"}
# The words of the coach's gap card (GapResults.tsx): no outcome says that the work worked or failed.
OUTCOME_WORDS = {"none": "nothing to follow", "unassessed": "not assessed",
                 "improvement_supported": "energy check-ins were higher after, and both checks met their bar",
                 "no_improvement_shown": "no improvement shown by these readings"}
DISAGREE = "no improvement claimed, the two checks disagree"  # its words for no_improvement_shown with SCD_TESTS_DISAGREE
REASON_WORDS = {"sessions": "too few sessions", "coded_chances": "too few chances", "share": "not shown often enough",
                "contexts": "too few settings", "span": "too short a time", "observers": "too few coaches", "lapsed": "not seen lately",
                "no_pattern_bar_in_force": "no bar in force", "PATTERN_BAR_NOT_IN_FORCE": "no bar in force",
                "no calibrated coach pair": "no two coaches have passed the check against each other, so no reading counts",
                "held": "a coach who has not passed the check read the same chance", "disputed": "coaches disagree on a chance",
                "no snapshot": "nothing saved", "TIER_NOT_ESTABLISHED": "the saved pattern is not established",
                "TOO_FEW_AFTER_POINTS": "too few check-ins after the start day", "TOO_FEW_BASELINE_POINTS": "too few earlier check-ins",
                "NOT_DELIVERED": "no start day yet", "TARGET_MEASURE_NOT_IN_TRIGGER": "the card was raised on soreness, not energy",
                "STRADDLING_POINT_EXCLUDED": "the check-in on the start day is left out",
                "RULING_C_ABSTAINED": "the checks could not judge these readings", "SCD_TESTS_DISAGREE": "the two checks disagree",
                "SCD_BASELINE_UNSTABLE": "the earlier readings were already moving",
                "CDC_BASELINE_ALREADY_IMPROVING": "the earlier readings were already improving",
                "Ratings for this week": "sessions this week have no rating", "Ratings for the usual week": "earlier sessions have no rating"}
SWITCHED_OFF = {"ladder": "the nightly save and the card on the knowledge page are built, each behind a switch that is off by default",
                "lesson": "held: a lesson bar is approved in code, but it is not in force and nothing in the app judges a lesson yet"}
STAGE_WORDS = {"tier": ("Fault pattern", TIER_WORDS), "suggestion": ("Suggestion", CARD_WORDS), "gap outcome": ("Before and after the work", OUTCOME_WORDS)}


def _plain(reason) -> str:
    """A reason code in words. Counts and the exact numbers of missing ratings stay in trace.csv."""
    return REASON_WORDS.get(reason.split(":")[0].rstrip("0123456789 "), reason)


def _answer(row, words) -> str:
    return DISAGREE if "SCD_TESTS_DISAGREE" in row["reasons"] else words[row["answer"]]


def _story(rows, stage) -> str:
    """The days on which the answer changed. A stretch without an answer gives the two reasons that came up on the most days."""
    title, words = STAGE_WORDS[stage]
    parts = []
    for told, stretch in groupby(rows, key=lambda r: _answer(r, words)):
        days = list(stretch)
        first = days[0]
        silent = Counter(x for r in days if r["state"] in ("abstains", "quiet", "waits")
                         for x in dict.fromkeys(map(_plain, r["reasons"] or ["load did not jump"])))
        why = [f"{reason}, {count} {'day' if count == 1 else 'days'}" for reason, count in silent.most_common(2)]
        parts.append(f"day {first['day']} {told}" + (f" ({'; '.join(why)})" if why else ""))
    return f"- {title}: " + ", then ".join(parts) + "."


def _checks_table(tally) -> list:
    stages = list(replay_run.STAGES)
    lines = ["| Check | " + " | ".join(stages) + " |", "|---|" + "---:|" * len(stages)]
    for check in replay_run.CHECKS:
        lines.append(f"| {check} | " + " | ".join(str(tally.get(f"check|{s}|{check}", 0)) for s in stages) + " |")
    return lines


def summary_page(meta, rows, many) -> str:
    shown, expected = replay_run.count(rows), replay_run.expectations(rows)
    total = Counter(shown)
    total.update(many)
    checks = {word: sum(v for k, v in total.items() if k.startswith("check|") and k.endswith(f"|{word}")) for word in replay_run.CHECKS}
    judged = sum(n for word, n in checks.items() if word not in (replay_run.BY_DESIGN, replay_run.NOT_JUDGED))
    thin, unexplained = checks[replay_run.THIN], checks[replay_run.UNEXPLAINED]
    lines = [
        "# Replay of a made-up gym", "", f"**{LABEL}**", "",
        *(["**Small check only:** too few athletes and days for the scripts to play out, so expect \"This did NOT happen\" below.", ""] if meta.get("tiny") else []),
        "## The two questions", "",
        f"- Did it ever answer on fewer records than the rules ask for? **{'No' if not thin else f'YES, on {thin} rows'}.**",
        f"- Was it ever silent when the rules called for an answer? **{'No' if not unexplained else f'YES, on {unexplained} rows'}.**", "",
        f"One row is one athlete, one step and one day, in the gym shown here and in {meta['gyms']} more. A separate counter that does "
        f"not use the copies of the app's code (`ppbf_sim/replay_check.py`) judged {judged} of the {sum(checks.values())} rows. The rest "
        "it did not judge: the lesson step is off, the athlete has no gap to follow, or a recovery gap is open. An open recovery gap keeps the two load cards (Rules 6 and 7) quiet, whatever the records say. "
        f"On days 1 to {replay_gym.BARS_FROM_DAY - 1} the app judges no pattern, because no bar is in force. The counter agrees, so those rows are \"correct silence\" below.", "",
        "**What it does not check:** in the before-and-after step it only counts the check-ins, 5 on each side. It does not check "
        "that the verdict on them, or the silence of the two checks, is right. A missing \"waiting on data\" card would not count as an alarm either. And a verdict never says why readings changed: no answer here says that the work worked or failed.", "",
        "A fault pattern is worked out at the end of a day; a coach can first see it the next morning.", "",
        "## Each made-up athlete", "", "Where it was silent, the page gives up to two of the most common reasons, and on how many days of that stretch each applied.", "",
        "What to expect of each athlete was written down before this run, but after trying the code on more than 120 other made-up gyms. "
        "So it is not a blind prediction.", ""]
    by: dict = {}
    for r in rows:
        by.setdefault((r["athlete"], r["stage"]), []).append(r)
    for athlete, found in expected.items():
        stages = {"A": ["tier"], "B": ["suggestion", "gap outcome"]}.get(athlete[5], list(STAGE_WORDS))
        lines += [f"**{athlete}**: {replay_gym.STORIES[athlete]}.", "", *(_story(by[athlete, s], s) for s in stages),
                  f"- Expected: {found['expected']}. **{'This happened' if found['happened'] else 'This did NOT happen'}** here, "
                  f"and in {many.get(f'expected|{athlete}', 0)} of the {meta['gyms']} other gyms.", ""]
    lines += ["## Steps a coach cannot see in the app yet", ""]
    lines += [f"- {stage}: {SWITCHED_OFF[stage]}" + (f" ({joined.removeprefix('no: ')} in `docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md`)." if "SIA-" in joined else ".")
              for stage, (_, joined, _) in replay_run.STAGES.items() if joined != "yes"]
    lines += ["", "## Left out of this gym", "", *(f"- {line}" for line in replay_gym.LEFT_OUT), "",
              "## Rows by check", "", LABEL, "", "The gym shown:", "", *_checks_table(shown), "",
              f"The {meta['gyms']} other gyms together:", "", *_checks_table(many), "",
              "## Why it was silent, in the other gyms", "", "Rows with each reason; one row can have several.", "",
              "| Step | Reason | Rows |", "|---|---|---:|"]
    reasons = sorted(((k.split("|")[1:], v) for k, v in many.items() if k.startswith("reason|")), key=lambda x: (x[0][0], -x[1], x[0][1]))
    lines += [f"| {stage} | {_plain(reason)} | {n} |" for (stage, reason), n in reasons]
    lines += ["", "## Where each step comes from", "", "Paths are under `apps/web/src/server/pilot/`. The numbers are from the Python copies.", "",
              "| Step | Code |", "|---|---|", *(f"| {s} | {code} |" for s, (_, _, code) in replay_run.STAGES.items()), "",
              f"Seeds {meta['seeds']}; {meta['days']} days; commit {meta['pins']['head']}; parity suite {meta['pins']['parity_suite'].split(' in ')[0]}.", ""]
    return "\n".join(lines)


def write_results(out: Path, meta, rows, many) -> str:
    out.mkdir(parents=True, exist_ok=True)
    with (out / "trace.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(replay_run.COLUMNS)
        for r in rows:
            writer.writerow(["yes" if v is True else "no" if v is False else "; ".join(v) if isinstance(v, list) else v for v in r.values()])
    doc = {"label": LABEL, **meta, "expected": replay_run.expectations(rows),
           "shown_gym": dict(sorted(replay_run.count(rows).items())), "other_gyms": dict(sorted(many.items()))}
    (out / "summary.json").write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8", newline="\n")
    page = summary_page(meta, rows, many)
    (out / "summary.md").write_text(page, encoding="utf-8", newline="\n")
    return page
