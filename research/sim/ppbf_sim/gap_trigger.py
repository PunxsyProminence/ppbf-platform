"""The gap-trigger process for item 8: a suggestion rule fires on a measure, then the outcome is judged.

Decision D8 (2026-12-22) judges a gap outcome on points: 5 points of the trigger measure before
the intervention's delivery and 5 after, by ruling C. Its open question is regression to the
mean: the points that made the rule fire were selected for being bad, so a baseline that holds
them makes any later point look better. This module reproduces that selection on a synthetic
series with the rules' own tests (the twins), so the null case carries it.

Two rules read a repeated measure (progressionSuggestions.ts):

* ``R1_readiness_falling`` (Rule 1): the 28-day window split into halves; fires when the newer
  half's mean is at least 1.0 below the older half's, with 2 or more points in each
  (twin ``progression_rules._readiness_dropped``). A COUNTERFACTUAL scenario: the app reads only
  readiness whose method is established and none is today (readinessProvenance.ts), so Rule 1
  cannot fire live; these cells assume an established readiness measure.
* ``R7_energy_decline`` (Rule 7's wellness part): the last 7 days against the 28 before; fires
  when energy fell 1.0 or more, 2 or more points each side (twin
  ``wellness_trend.read_wellness_declines``). Rule 7 also needs a load jump; here the jump is
  present at every evaluation (no gate), so these cells are conditional on continuous load
  eligibility. Energy is a 1-5 whole number (wellnessScales.ts): R7 on ``int_1_5`` is the
  app-conforming scenario; every other rule-and-scale pair is a sensitivity scenario.

Days become points at ``POINTS_PER_WEEK`` (an assumption: one reading per session, three
sessions a week). The rule fires on the first window that meets it; the intervention is
delivered ``lag`` points later. Baseline variants, each the last 5 pre-delivery points that remain:

* ``include``: nothing removed (ChatGPT's half of D8: keep the points, correct by simulation);
* ``exclude_trigger``: the window's firing side removed (newer half, or the last 7 days);
* ``exclude_window``: the whole window the rule read removed (Claude's half of D8, widest reading).
"""

from __future__ import annotations

from . import synth
from .progression_rules import _readiness_dropped
from .wellness_trend import read_wellness_declines

POINTS_PER_WEEK = 3

TRIGGERS = {
    # name -> (points the rule reads, points on its firing side)
    "R1_readiness_falling": (4 * POINTS_PER_WEEK, 2 * POINTS_PER_WEEK),
    "R7_energy_decline": (5 * POINTS_PER_WEEK, POINTS_PER_WEEK),
}
VARIANTS = ("include", "exclude_trigger", "exclude_window")


def _mean(values) -> float:
    total = 0
    for value in values:
        total = total + value
    return total / len(values)


def fires(trigger: str, window) -> bool:
    """Whether the rule fires on this window (oldest point first), by the rule's own twin."""
    length, firing = TRIGGERS[trigger]
    return fires_halves(trigger, window[:length - firing], window[length - firing:])


def fires_halves(trigger: str, older, newer) -> bool:
    """The same test on the window's two sides; a side may be short when the record is (8b, D26)."""
    older_avg = _mean(older) if older else None  # SQL avg over no rows is NULL
    newer_avg = _mean(newer) if newer else None
    if trigger == "R1_readiness_falling":
        return _readiness_dropped({
            "readiness_early_avg": older_avg, "readiness_late_avg": newer_avg,
            "readiness_early_count": len(older), "readiness_late_count": len(newer),
        })
    row = {
        "athlete_id": "synthetic",
        "energy_recent_avg": newer_avg, "energy_recent_count": len(newer),
        "energy_prior_avg": older_avg, "energy_prior_count": len(older),
        "soreness_recent_avg": None, "soreness_recent_count": 0,
        "soreness_prior_avg": None, "soreness_prior_count": 0,
    }
    return any(decline["item"] == "energy" for decline in read_wellness_declines([row]))


def baselines(values, fired_at: int, trigger: str, lag: int, baseline_points: int) -> dict:
    """The three baselines for a rule that fired on the window ending at ``fired_at``."""
    length, firing = TRIGGERS[trigger]
    last_pre = fired_at + lag
    removed = {
        "include": set(),
        "exclude_trigger": set(range(fired_at - firing + 1, fired_at + 1)),
        "exclude_window": set(range(fired_at - length + 1, fired_at + 1)),
    }
    out = {}
    for variant in VARIANTS:
        kept = [i for i in range(last_pre, -1, -1) if i not in removed[variant]][:baseline_points]
        out[variant] = [values[i] for i in reversed(kept)] if len(kept) == baseline_points else None
    return out


def gap_trigger_case(rng, trigger: str, phi: float, scale: str, effect: float, lag: int,
                     baseline_points: int, after_points: int, horizon: int):
    """One athlete: None when the rule never fires in ``horizon`` points, else (baselines, after).

    Monitoring starts where every variant has 5 points left, so none is unassessed for want of record.
    """
    length, _ = TRIGGERS[trigger]
    start = length + baseline_points - 1
    latent = synth.latent_ar1(rng, start + horizon + lag + after_points, phi)
    values = [synth.to_scale(y, scale) for y in latent]
    for fired_at in range(start, start + horizon):
        if fires(trigger, values[fired_at - length + 1:fired_at + 1]):
            break
    else:
        return None
    first_after = fired_at + lag + 1
    after = [synth.to_scale(latent[i] + effect, scale) for i in range(first_after, first_after + after_points)]
    return baselines(values, fired_at, trigger, lag, baseline_points), after


# ---- Item 8b (the functions above are 8a's and unchanged in behaviour) ----

VARIANTS_B = (*VARIANTS, "exclude_window_lag")  # also drops the readings between the window and delivery


def baselines_b(values, fired_at: int, trigger: str, lag: int, baseline_points: int) -> dict:
    """8a's three baselines plus ``exclude_window_lag``; None where fewer than ``baseline_points`` remain (D26)."""
    length, firing = TRIGGERS[trigger]
    removed = {
        "include": range(0),
        "exclude_trigger": range(fired_at - firing + 1, fired_at + 1),
        "exclude_window": range(fired_at - length + 1, fired_at + 1),
        "exclude_window_lag": range(fired_at - length + 1, fired_at + lag + 1),
    }
    out = {}
    for variant in VARIANTS_B:
        kept = [i for i in range(fired_at + lag, -1, -1) if i not in removed[variant]][:baseline_points]
        out[variant] = [values[i] for i in reversed(kept)] if len(kept) == baseline_points else None
    return out


def rtm_case_b(rng, trigger: str, phi: float, scale: str, trend: float, effect: float, lag: int, gate: float,
               record: str, horizon: int, baseline_points: int = 5, after_points: int = 5, unselected: bool = False):
    """One athlete for item 8b: None when the rule never fires in ``horizon`` monitored points.

    ``trend``: latent SD per point toward better, zero at the first monitored point. ``gate``: Rule 7's
    load-jump eligibility, each week (``POINTS_PER_WEEK`` points from the record's first) open with this
    probability, drawn independently of the measure; 1.0 is 8a's always-open gate. ``record``: "long"
    starts monitoring where every variant has its baseline (8a); "first_point" starts at the record's
    first point the rule can read (2 older points), so a variant can be left unassessed (D26).
    ``unselected``: also an independent series with no trigger, judged at the same points with the same
    removals, so the gap is measured apart from the selection. Returns a dict with ``selected`` (and
    ``unselected``) as (baselines, after), plus ``fired_at``.
    """
    length, firing = TRIGGERS[trigger]
    start = length + baseline_points - 1 if record == "long" else firing + 1
    total = start + horizon + lag + after_points

    def series():
        latent = synth.latent_ar1(rng, total, phi)
        return latent, [synth.to_scale(latent[t] + trend * (t - start), scale) for t in range(total)]

    latent, values = series()
    open_weeks = [gate >= 1 or rng.random() < gate for _ in range(-(-total // POINTS_PER_WEEK))]
    for fired_at in range(start, start + horizon):
        if not open_weeks[fired_at // POINTS_PER_WEEK]:
            continue
        first = max(0, fired_at - length + 1)
        split = max(first, fired_at - firing + 1)
        if fires_halves(trigger, values[first:split], values[split:fired_at + 1]):
            break
    else:
        return None
    first_after = fired_at + lag + 1
    after = [synth.to_scale(latent[t] + trend * (t - start) + effect, scale)
             for t in range(first_after, first_after + after_points)]
    out = {"fired_at": fired_at, "open_weeks": open_weeks,
           "selected": (baselines_b(values, fired_at, trigger, lag, baseline_points), after)}
    if unselected:
        _, fresh = series()
        out["unselected"] = (baselines_b(fresh, fired_at, trigger, lag, baseline_points),
                             fresh[first_after:first_after + after_points])
    return out
