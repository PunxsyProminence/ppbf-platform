"""Twins of what stands between one lesson and the stronger labels. The TypeScript and the SQL are the source of truth.

golden/lesson_repeat.json (the real lesson engine and label step) holds ``engine_blockers``, ``probe_failure`` and
``label``; golden/lesson_start.json (the real SQL) holds ``snapshot_when_begun``. ``relapsed_at`` follows the approved
bar's "3 faults in a row, back inside the baseline range" (learningPolicies.ts) as open pull request #3125 reads it
(calls G and K); that code is not on main, and ``within_limit`` (SHADOW_LESSON_BAR_V2.md section 4) has no app code at
all, so hand-worked cases hold those two.

A session is (at, coach, chances): ``at`` in ms, chances [(shown, setting)] a minute apart, in time order. Not
modelled, and taken as met: calibration, times of day, attempts coded twice, sessions split by a lesson's start.
"""

from __future__ import annotations

from ppbf_sim import run_lesson

DAY_MS = 86_400_000
MINUTE_MS = 60_000
RETENTION_DAYS = 1  # lessonPolicyApprovedV2.ts, as the two values below; the golden test compares all of these
FLOOR, CEILING = run_lesson.FLOORS.index(0.96), run_lesson.CEILINGS.index(0.2)
PROBE_FROM_MS, PROBE_TO_MS = 24 * 3_600_000, 7 * DAY_MS  # learningPolicyApprovedV1.ts delayedProbe
FAULTS_IN_A_ROW = 3  # learningPolicyApprovedV1.ts regressionAfterConsecutive
POINTS = 5  # learningPolicyApprovedV1.ts baselinePoints, afterPoints
NEEDED = {"improved_after": 1, "likely_worked": 2, "worked_replicated": 3}


def rates(sessions, only=None) -> tuple:
    """One fault rate a session; with ``only``, of the chances in that setting, where a session has any."""
    kept = ([shown for shown, setting in chances if only is None or setting == only] for _, _, chances in sessions)
    return tuple(shown.count(True) / len(shown) for shown in kept if shown)


def ruling_c(before: tuple, after: tuple, ceiling: int = CEILING) -> str:
    if len(before) < POINTS or len(after) < POINTS:
        return "insufficient_evidence"
    return run_lesson.verdict(run_lesson.judge(before, after), FLOOR, ceiling)


SCD = {"insufficient_evidence": "SCD_PHASE_TOO_SHORT", "baseline_unstable": "SCD_BASELINE_UNSTABLE",
       "no_effect_detected": "SCD_NO_EFFECT_DETECTED"}


def _coaches(sessions, only) -> set:
    """The coaches of the readings in the series compared (lessons.ts, seriesObserverBlockers)."""
    return {coach for _, coach, chances in sessions if any(only is None or setting == only for _, setting in chances)}


def engine_blockers(before, after, start: int, end, look: int, trained, only=None, ceiling: int = CEILING) -> list:
    """evaluateValidatedAthleteLesson's blockers for a delivered lesson the coach reviewed as a match, sorted."""
    blockers = []
    chances = [(at + k * MINUTE_MS, shown, setting) for at, _, session in after for k, (shown, setting) in enumerate(session)]
    ended = end is not None and end >= start
    if not any(not shown and setting != trained for _, shown, setting in chances):
        blockers.append("NO_TRANSFER_EVIDENCE")
    held_from = (end if ended else start) + RETENTION_DAYS * DAY_MS
    if look < held_from:
        blockers.append("RETENTION_WINDOW_NOT_ELAPSED")
    elif not any(not shown and at >= held_from for at, shown, _ in chances):
        blockers.append("NO_RETENTION_EVIDENCE")
    watched_from = end if ended and end <= look else start
    if any(shown and setting == trained and at >= watched_from for at, shown, setting in chances):
        blockers.append("POST_INTERVENTION_REGRESSION")
    if _coaches(before, only) != _coaches(after, only):
        blockers.append("SERIES_OBSERVERS_DIFFER")
    word = SCD.get(ruling_c(rates(before, only), rates(after, only), ceiling))
    return sorted(blockers + ([word] if word else []))


def probe_failure(before, after, start: int, end, only=None):
    """Calls E and F: the first session 24 hours to 7 days after the lesson beats every session before it, or why not."""
    if end is None or end < start:
        return "LESSON_NOT_ENDED"
    probe = next((r for s in after if PROBE_FROM_MS <= s[0] - end <= PROBE_TO_MS for r in rates([s], only)), None)
    best = min(rates(before, only), default=None)
    if probe is None or best is None:
        return "NO_DELAYED_PROBE_IN_WINDOW"
    if best == 0:
        return "BASELINE_RANGE_REACHES_ZERO"
    return None if probe < best else "DELAYED_PROBE_NOT_HELD"


def _closes(lesson) -> float:
    ended = lesson["end"] is not None and lesson["end"] >= lesson["start"]
    return max(lesson["look"], lesson["end"]) if ended and lesson["look"] is not None else float("inf")


def open_alongside(lesson, lessons) -> list:
    """Call B: the other lessons open at any time from this one's start to its look."""
    until = float("inf") if lesson["look"] is None else lesson["look"]
    return [o for o in lessons if o is not lesson and o["start"] <= until and _closes(o) > lesson["start"]]


def label(lesson, lessons, overlap_counts: bool = True) -> tuple:
    """decideLessonLabel for ``lesson``: (its label or None, the lessons behind it, oldest first).

    A lesson is {start, end, look, drill, eligible, standing, probe}; ``probe`` is ``probe_failure``'s answer.
    """
    def counts(of, staggered: bool) -> bool:
        return (of["look"] is not None and of["eligible"] and of["standing"]
                and not (staggered and (of["probe"] or (overlap_counts and open_alongside(of, lessons)))))

    if not counts(lesson, False):
        return None, []
    if not counts(lesson, True):
        return "improved_after", [lesson]
    earlier = [o for o in lessons if o is not lesson and o["drill"] == lesson["drill"] and o["start"] < lesson["start"]
               and counts(o, True) and o["look"] <= lesson["look"]]
    behind = [*sorted(earlier, key=lambda o: o["start"]), lesson]
    return [name for name, needed in NEEDED.items() if len(behind) >= needed][-1], behind


def snapshot_when_begun(saves, start, now):
    """SIA-23: the newest snapshot, in the order they were saved, among those saved by the start. None without one."""
    if start is None or start > now:
        return None
    return next((name for name, saved_at in reversed(saves) if saved_at <= start), None)


def relapsed_at(sessions, best: float, only=None):
    """Index of the first session since the look that ends a run of 3 faults back inside the baseline range, or None.

    ``best`` is the baseline's lowest rate. A clear chance, or a fault in a session better than that, breaks the run.
    The app takes chances at one instant as one step (ALGO-TIER-TIES); here no two share one, so the run is the same.
    """
    run = 0
    for i, session in enumerate(sessions):
        inside = [rate >= best for rate in rates([session], only)]
        for shown, setting in session[2]:
            if only is None or setting == only:
                run = run + 1 if shown and inside[0] else 0
                if run == FAULTS_IN_A_ROW:
                    return i
    return None


def within_limit(sessions_since_tier: int, limit: int) -> bool:
    """The 8-session limit: sessions between the one that reached the tier and the lesson. 0 is the lesson right after it."""
    return sessions_since_tier <= limit
