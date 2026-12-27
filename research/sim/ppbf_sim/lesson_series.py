"""ALGO-LESSON-BAR-V2: seeded synthetic lessons as the lesson engine reads them (synthetic data only).

Twins (the TypeScript is the source of truth; golden/lesson_series.json holds the vectors):
``session_rates`` is ``buildSessionRateSeries`` (patterns/inference/drift.ts) and
``established_counts`` is the counting half of ``evaluatePatternTiers`` (patterns/tiers.ts: share,
sessions, chances, span, lapse, over the bar's currency window). Contexts, observers and disputes
are not modelled: a synthetic pattern is taken to meet them.

The generator: one session's log-odds of showing the fault are a start level, AR(1) noise, a trend
toward better (down) and, once the lesson begins, a step down. Its chances are Bernoulli draws. A
lesson exists only if the behaviour became ``established`` and still was at the last session before
the lesson began (D23; App Overwatch's SIA-23 answer), which is the selection being measured.
"""

from __future__ import annotations

import math

from . import synth

# learningPolicyApprovedV1.ts, tiers.established and currentWithinDays; the golden test compares them.
ESTABLISHED = {"minimumSessions": 7, "minimumCodedChances": 12, "minimumShare": 0.9, "minimumSpanDays": 28,
               "lapseAfterMisses": 2}
CURRENT_WITHIN_DAYS = 84
HORIZON = 36  # sessions watched for the tier; an assumption, as RTM_HORIZON was in item 8


def session_rates(readings) -> list:
    """[{sessionId, at (epoch ms), occurrence}] -> one {sessionId, trials, occurrences, rate} a session, in time order."""
    groups = {}
    for reading in readings:
        groups.setdefault(reading["sessionId"], []).append(reading)
    points = []
    for session_id, members in groups.items():
        shown = len([m for m in members if m["occurrence"]])
        points.append((min(m["at"] for m in members), session_id,
                       {"sessionId": session_id, "trials": len(members), "occurrences": shown,
                        "rate": shown / len(members)}))
    return [point for _, _, point in sorted(points, key=lambda p: (p[0], p[1]))]


def current(sessions, as_of_day: int) -> list:
    """The (day, chances) sessions inside the currency window, by tiers.ts's day comparison."""
    return [s for s in sessions if s[0] >= as_of_day - CURRENT_WITHIN_DAYS]


def established_counts(sessions, as_of_day: int, bar=ESTABLISHED) -> dict:
    """``sessions`` is [(day, [True where the fault showed, ...])], oldest first, chances in time order."""
    kept = current(sessions, as_of_day)
    chances = [shown for _, session in kept for shown in session]
    occurrences = chances.count(True)
    trailing = 0
    while trailing < len(chances) and not chances[-1 - trailing]:
        trailing += 1
    share = occurrences / len(chances) if chances else None
    span = kept[-1][0] - kept[0][0] if kept else None
    shortfalls = []
    if len(kept) < bar["minimumSessions"]:
        shortfalls.append("sessions")
    if len(chances) < bar["minimumCodedChances"]:
        shortfalls.append("coded_chances")
    if share is None or share < bar["minimumShare"]:
        shortfalls.append("share")
    if span is None or span < bar["minimumSpanDays"]:
        shortfalls.append("span")
    if trailing >= bar["lapseAfterMisses"]:
        shortfalls.append("lapsed")
    return {"sessions": len(kept), "codedChances": len(chances), "occurrences": occurrences, "share": share,
            "spanDays": span, "trailingMisses": trailing, "shortfalls": shortfalls}


def logit(share: float) -> float:
    return math.log(share / (1 - share))


def lesson_case(rng, cell: dict, after_points: int):
    """(baselines by rule, after rates), or None when no lesson could start.

    ``effect`` is 0 for no effect, else the share a session at the start level falls to. ``observer``
    is the share of shown faults the after-lesson coach still records (1 = the same coach throughout).
    """
    level, sd = logit(cell["level"]), cell["sd"]
    step = level - logit(cell["effect"]) if cell["effect"] else 0.0
    noise = synth.latent_ar1(rng, HORIZON + cell["lag"] + after_points, cell["phi"])
    sessions = []

    def draw(shift: float, observer: float) -> None:
        t = len(sessions)
        odds = level + sd * (noise[t] - cell["trend"] * t) - shift
        p = 1 / (1 + math.exp(-odds))
        shown = [rng.random() < p for _ in range(cell["chances"])]
        if observer < 1:
            shown = [s and rng.random() < observer for s in shown]
        sessions.append((t * 7 // cell["per_week"], shown))

    def established() -> bool:
        return not established_counts(sessions, sessions[-1][0])["shortfalls"]

    while True:
        draw(0.0, 1)
        if len(sessions) >= ESTABLISHED["minimumSessions"] and established():
            break
        if len(sessions) == HORIZON:
            return None
    for _ in range(cell["lag"]):
        draw(0.0, 1)
    if cell["lag"] and not established():
        return None
    start = len(sessions)
    for _ in range(after_points):
        draw(step, cell["observer"])
    rates = [shown.count(True) / len(shown) for _, shown in sessions]
    record = len(current(sessions[:start], sessions[start - 1][0]))
    return {"record": rates[start - record:start], "last_5": rates[start - 5:start]}, rates[start:]
