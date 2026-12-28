"""The replay's plain counter: was there enough on file for an answer that day?

It counts the made-up records by hand and calls no twin, so a twin that answers on too little, or stays
silent for no reason, shows. It reads the same approved bars. One behaviour, whole reports, one tap per
coach and chance, and no rest weeks: only what replay_gym.py makes.
"""

from __future__ import annotations

from fractions import Fraction
from itertools import combinations


def _agree_well(pairs, bar) -> bool:
    """The newest run of paired answers that holds both answers: agreement and kappa."""
    size = bar["minimumPairedJudgments"]
    for end in range(len(pairs), size - 1, -1):
        run = pairs[end - size:end]
        same = Fraction(sum(a == b for a, b in run), size)
        yes_a, yes_b = (Fraction(sum(r[i] for r in run), size) for i in (0, 1))
        chance = yes_a * yes_b + (1 - yes_a) * (1 - yes_b)
        if chance != 1:
            return same >= Fraction(str(bar["minimumAgreement"])) and (same - chance) / (1 - chance) >= Fraction(str(bar["minimumKappa"]))
    return False


def checked_coaches(taps, day, bars) -> set:
    """The coach pairs that count on this day, from every tap of the gym so far."""
    if bars is None:
        return set()
    taps = [t for t in taps if t["day"] <= day]
    bar, first = bars["observer_calibration"], day - bars["pattern_formation"]["currentWithinDays"]
    chances: dict = {}
    for t in taps:
        chances.setdefault((t["day"], t["observed_at"], t["episode_id"]), {})[t["observer_account_id"]] = t["polarity"] == "occurrence"
    good = set()
    for a, b in combinations(sorted({t["observer_account_id"] for t in taps}), 2):
        both = [(answers[a], answers[b]) for _, answers in sorted(chances.items()) if a in answers and b in answers]
        either_days = {d for (d, *_), answers in chances.items() if d >= first and (a in answers or b in answers)}
        both_days = {d for (d, *_), answers in chances.items() if d >= first and a in answers and b in answers}
        if both_days and Fraction(len(both_days), len(either_days)) >= Fraction(str(bar["ongoingDoubleCodedShare"])) and _agree_well(both, bar):
            good.add(frozenset((a, b)))
    return good


def tier(taps, day, bars, good) -> dict:
    """The highest tier one athlete's taps support, and what stands in the way of the lowest."""
    if bars is None:
        return {"tier": None, "why": ["no bar in force"]}
    bar = bars["pattern_formation"]
    trusted = {coach for pair in good for coach in pair}
    chances: dict = {}
    for t in taps:
        if day - bar["currentWithinDays"] <= t["day"] <= day:
            chances.setdefault((t["day"], t["episode_id"]), []).append(t)
    counted, held, disputed = [], 0, 0
    for _, answers in sorted(chances.items()):
        known = [t for t in answers if t["observer_account_id"] in trusted]
        if not known or any(frozenset(p) not in good for p in combinations([t["observer_account_id"] for t in known], 2)):
            continue
        if len({t["polarity"] for t in known}) > 1:
            disputed += 1
        elif len(known) < len(answers):
            held += 1
        else:
            counted.append(known)
    shown = [c for c in counted if c[0]["polarity"] == "occurrence"]
    days = [c[0]["day"] for c in counted]
    sessions = set(days)
    coach_days: dict = {}
    for c in counted:
        for t in c:
            coach_days.setdefault(t["observer_account_id"], set()).add(t["day"])
    saw_it = {t["observer_account_id"] for c in shown for t in c}
    misses = 0
    while misses < len(counted) and counted[-1 - misses][0]["polarity"] != "occurrence":
        misses += 1
    both_read = len({c[0]["day"] for c in counted if len(c) > 1})

    def missing(need) -> list:
        rule = need["observers"]
        able = [c for c in saw_it if len(coach_days[c]) >= (rule["minimumSessionsPerCoach"] or 0)]
        enough_coaches = len(able) >= rule["minimumCoaches"] and (
            not rule["coachesMustAgree"] or any(frozenset(p) in good for p in combinations(able, 2)))
        if rule["orDoubleCodedShare"] is not None and sessions:
            enough_coaches = enough_coaches or Fraction(both_read, len(sessions)) >= Fraction(str(rule["orDoubleCodedShare"]))
        return [words for words, short in (
            ("too few sessions", len(sessions) < need["minimumSessions"]),
            ("too few chances", len(counted) < need["minimumCodedChances"]),
            ("not shown often enough", not counted or Fraction(len(shown), len(counted)) < Fraction(str(need["minimumShare"]))),
            ("too few settings", len({c[0]["task_context_key"] for c in shown}) < need["minimumContexts"]),
            ("too short a time", not days or days[-1] - days[0] < need["minimumSpanDays"]),
            ("too few coaches", not enough_coaches),
            ("not seen lately", misses >= need["lapseAfterMisses"])) if short]

    why = missing(bar["tiers"]["emerging"])
    why += ["coaches disagree"] if disputed else []
    why += ["no coach pair checked yet"] if not good else []
    if held:
        return {"tier": None, "why": [*why, "a coach not checked yet read the same chance"]}
    met = [name for name in ("emerging", "pattern", "established") if not missing(bar["tiers"][name])]
    return {"tier": met[-1] if met else None, "why": why}


def suggestion(sessions, check_ins, day) -> dict:
    """The card the raw records call for (Rule 6 or 7, by their own thresholds), and whether load can be compared."""
    weeks: list = [[] for _ in range(5)]
    for s in sessions:
        if 0 <= day - s["day"] < 35:
            weeks[(day - s["day"]) // 7].append(s)
    rated = [[s for s in week if s["rpe"] is not None] for week in weeks]
    loads = [sum(s["rpe"] * s["minutes"] for s in week) for week in rated]
    full = [4 * len(r) >= 3 * len(w) for r, w in zip(rated, weeks)]
    usual = [load for load, week in zip(loads[1:], weeks[1:]) if week]
    why = [] if weeks[0] else ["no session this week"]
    why += ["sessions without a rating"] if not all(full) else []
    why += ["too few weeks to compare with"] if len(usual) < 3 else []
    if why:
        return {"card": None, "why": why}
    if loads[0] * len(usual) < 2 * sum(usual):
        return {"card": None, "why": []}
    recent = [c for d, c in check_ins if 0 <= day - d < 7]
    before = [c for d, c in check_ins if 7 <= day - d < 35]
    fell = []
    if len(recent) >= 2 and len(before) >= 2:
        for item, worse in (("energy", -1), ("soreness", 1)):
            change = Fraction(sum(c[item] for c in recent), len(recent)) - Fraction(sum(c[item] for c in before), len(before))
            fell += [item] if worse * change >= 1 else []
    return {"card": "load_up_wellness_down" if fell else "load_jumped", "why": [], "worse": fell}


def gap_readings(check_ins, confirmed, started, day) -> tuple:
    """How many check-ins so far the did-it-work question has on each side of the day the work started, up to 5."""
    before = [d for d, _ in check_ins if d < started and d <= day and not confirmed - 6 <= d <= confirmed]
    return min(5, len(before)), min(5, len([d for d, _ in check_ins if started < d <= day]))
