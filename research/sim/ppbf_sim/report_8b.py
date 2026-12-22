"""Item 8b: the pre-registered selection rule, the hold-out judgement and results/item8b/tables.md.

Rule (PREREGISTRATION_8b.md): a candidate HOLDS on a scope when every null cell's 95% Wilson upper
bound is at or below 5%; among holders the highest mean power at a 1 latent SD step wins, then the
lower worst null rate, then the variant that removes less, then the lower floor and higher ceiling.
On the hold-out a selection is CONFIRMED when every null cell's point estimate is at or below 5%.
"""

from __future__ import annotations

import json
from pathlib import Path

from . import run_b
from .gap_trigger import VARIANTS_B
from .run_a import wilson

ALPHA = 0.05
DECISION_TRENDS = (0.0, 0.02, 0.05)  # plain trend 0.1 is a sensitivity scenario
POWER_EFFECT = 1.0


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def cells(doc, kind, effect, app=None, phase=None, trends=None):
    out = []
    for r in doc["results"]:
        c = r["cell"]
        if r["kind"] != kind or c["effect"] != effect:
            continue
        if app is not None and ((c["trigger"], c["scale"]) == run_b.APP) != app:
            continue
        if phase is not None and (c["baseline"], c["treatment"]) != phase:
            continue
        if trends is not None and c["trend"] not in trends:
            continue
        out.append((c, r["tally"]))
    return out


def _sizes(cell):
    return (cell["baseline"], cell["treatment"]) if "baseline" in cell else (5, 5)


def _tally(tally, variant):
    return tally[variant] if variant else tally


def judge(null, power, variant, floor, ceiling) -> dict:
    """One candidate on one scope: worst null cell (point, upper bound), cells above alpha, mean power."""
    worst_point = worst_upper = 0.0
    above = above_whole = 0
    for cell, tally in null:
        u = run_b.under(_tally(tally, variant), *_sizes(cell), floor, ceiling)
        if not u["cases"]:
            continue
        low, high = wilson(u["effect"], u["cases"])
        point = u["effect"] / u["cases"]
        worst_point, worst_upper = max(worst_point, point), max(worst_upper, high)
        above += point > ALPHA
        above_whole += low > ALPHA
    rates = []
    for cell, tally in power:
        u = run_b.under(_tally(tally, variant), *_sizes(cell), floor, ceiling)
        rates.append(u["effect"] / (u["cases"] + u["unassessed"]))
    return {"variant": variant, "floor": floor, "ceiling": ceiling, "holds": worst_upper <= ALPHA,
            "worst_point": worst_point, "worst_upper": worst_upper, "null_cells": len(null),
            "cells_above_alpha": above, "cells_whole_ci_above_alpha": above_whole,
            "power": sum(rates) / len(rates) if rates else None}


def _order(row):
    return (-row["power"], row["worst_point"], VARIANTS_B.index(row["variant"]) if row["variant"] else 0,
            row["floor"], -row["ceiling"])


def best(rows) -> dict:
    holders = [r for r in rows if r["holds"]]
    if holders:
        return {**min(holders, key=_order), "holders": len(holders)}
    return {**min(rows, key=lambda r: (r["worst_upper"], -r["power"])), "holders": 0, "closest_only": True}


def grid(null, power, variants):
    return [judge(null, power, v, f, c) for v in variants for f in run_b.FLOORS for c in run_b.CEILINGS]


def select(rtm, plain) -> dict:
    gap_null, gap_power = cells(rtm, "rtm_b", 0.0, app=True), cells(rtm, "rtm_b", POWER_EFFECT, app=True)
    rows = grid(gap_null, gap_power, VARIANTS_B)
    out = {"item": "8b", "alpha": ALPHA, "power_effect": POWER_EFFECT, "floors": run_b.FLOORS,
           "ceilings": run_b.CEILINGS, "decision_1_gap": best(rows),
           "per_variant_gap": {v: best([r for r in rows if r["variant"] == v]) for v in VARIANTS_B}}
    plain_null = cells(plain, "plain", 0.0, trends=DECISION_TRENDS)
    plain_power = cells(plain, "plain", POWER_EFFECT, trends=DECISION_TRENDS)
    out["decision_2_plain"] = best(grid(plain_null, plain_power, [None]))
    out["per_phase_plain"] = {}
    for phase in sorted({_sizes(c) for c, _ in plain_null}):
        null = [x for x in plain_null if _sizes(x[0]) == phase]
        power = [x for x in plain_power if _sizes(x[0]) == phase]
        out["per_phase_plain"][f"{phase[0]}v{phase[1]}"] = best(grid(null, power, [None]))
    return out


def confirm(selection, holdout) -> dict:
    """Judge each selection once on the hold-out file; confirmed = no null cell's point estimate above 5%."""
    gap = (cells(holdout, "rtm_b", 0.0, app=True), cells(holdout, "rtm_b", POWER_EFFECT, app=True))
    plain = (cells(holdout, "plain", 0.0), cells(holdout, "plain", POWER_EFFECT))
    picks = [("decision_1_gap", selection["decision_1_gap"], gap), ("decision_2_plain", selection["decision_2_plain"], plain)]
    for name, pick in selection["per_phase_plain"].items():
        phase = tuple(int(p) for p in name.split("v"))
        picks.append((f"plain_{name}", pick, tuple([x for x in part if _sizes(x[0]) == phase] for part in plain)))
    out = {}
    for name, pick, (null, power) in picks:
        if pick.get("closest_only"):
            out[name] = {"confirmed": None, "reason": "nothing selected on exploration"}
            continue
        row = judge(null, power, pick["variant"], pick["floor"], pick["ceiling"])
        out[name] = {**row, "confirmed": row["cells_above_alpha"] == 0}
    return out


# ---- tables.md ----

def _pct(effect, cases, ci=True):
    if not cases:
        return "-"
    low, high = wilson(effect, cases)
    text = f"{100 * effect / cases:.2f}"
    return f"{text} ({100 * low:.2f}-{100 * high:.2f})" if ci else text


def _table(header, rows) -> list:
    return ["| " + " | ".join(header) + " |", "|" + "---|" * len(header), *("| " + " | ".join(r) + " |" for r in rows), ""]


def _value(value, open_value):
    return "OPEN" if value == open_value else f"{value:g}"


def _policy(policy) -> str:
    return f"floor {_value(policy[0], run_b.OPEN[0])} / ceiling {_value(policy[1], run_b.OPEN[1])}"


def _pick_row(name, r):
    return [name, str(r["variant"] or "-"), _value(r["floor"], run_b.OPEN[0]), _value(r["ceiling"], run_b.OPEN[1]),
            "yes" if r["holds"] else "NO", f"{100 * r['worst_point']:.2f}", f"{100 * r['worst_upper']:.2f}",
            f"{r['cells_above_alpha']} / {r['null_cells']}", f"{100 * r['power']:.2f}", str(r.get("holders", ""))]


PICK_HEADER = ["scope", "variant", "NAP floor", "trend ceiling", "holds", "worst null %", "worst upper %",
               "null cells above 5%", "mean power % (1 SD)", "holders"]


def _rtm_grid_table(title, docs_cells, policy, unselected=False, per_fired=False):
    floor, ceiling = policy
    names = [*VARIANTS_B, *(f"unselected_{v}" for v in VARIANTS_B)] if unselected else list(VARIANTS_B)
    rows = []
    for cell, tally in sorted(docs_cells, key=lambda x: (-x[0]["gate"], x[0]["lag"], x[0]["trend"], x[0]["phi"])):
        row = [f"{cell['gate']:g}", str(cell["lag"]), f"{cell['trend']:g}", f"{cell['phi']:g}"]
        for name in names:
            u = run_b.under(tally[name], 5, 5, floor, ceiling)
            row.append(_pct(u["effect"], u["cases"] + (u["unassessed"] if per_fired else 0), ci=not unselected))
        rows.append(row)
    return [f"### {title}", ""] + _table(["gate", "lag", "trend", "phi", *names], rows)


def _d26_table(d26, policy):
    floor, ceiling = policy
    rows = []
    for cell, tally in sorted(cells(d26, "d26_b", 0.0), key=lambda x: (-x[0]["gate"], x[0]["lag"], x[0]["trend"], x[0]["phi"])):
        row = [f"{cell['gate']:g}", str(cell["lag"]), f"{cell['trend']:g}", f"{cell['phi']:g}"]
        for v in VARIANTS_B:
            u = run_b.under(tally[v], 5, 5, floor, ceiling)
            row.append(f"{100 * u['unassessed'] / (u['cases'] + u['unassessed']):.1f} / {_pct(u['effect'], u['cases'], ci=False)}")
        rows.append(row)
    return _table(["gate", "lag", "trend", "phi", *VARIANTS_B], rows)


def _sensitivity_table(rtm, policies):
    rows = []
    for trigger, scale, gate in run_b.SENSITIVITY_SCENARIOS + run_b.APP_SCENARIOS:
        null = [x for x in cells(rtm, "rtm_b", 0.0) if (x[0]["trigger"], x[0]["scale"], x[0]["gate"]) == (trigger, scale, gate)]
        for v in VARIANTS_B:
            row = [trigger, scale, f"{gate:g}", v]
            for floor, ceiling in policies:
                r = judge(null, [], v, floor, ceiling)
                row.append(f"{100 * r['worst_point']:.2f} ({r['cells_above_alpha']})")
            gapped = judge(null, [], f"unselected_{v}", *run_b.OPEN)
            row.append(f"{100 * gapped['worst_point']:.2f} ({gapped['cells_above_alpha']})")
            rows.append(row)
    header = ["rule", "scale", "gate", "variant", *(_policy(p) for p in policies),
              "unselected, same gap, OPEN"]
    return _table(header, rows)


def _plain_table(plain, policies):
    rows = []
    phases = sorted({_sizes(c) for c, _ in cells(plain, "plain", 0.0)})
    for phase in phases:
        for scale in ("continuous", "int_1_10", "int_1_5"):
            for trend in run_b.PLAIN_GRID_B["trends"]:
                null = [x for x in cells(plain, "plain", 0.0, phase=phase, trends=(trend,)) if x[0]["scale"] == scale]
                power = [x for x in cells(plain, "plain", POWER_EFFECT, phase=phase, trends=(trend,)) if x[0]["scale"] == scale]
                row = [f"{phase[0]} v {phase[1]}", scale, f"{trend:g}"]
                for floor, ceiling in policies:
                    r = judge(null, power, None, floor, ceiling)
                    row.append(f"{100 * r['worst_point']:.2f} / {100 * r['power']:.1f}")
                rows.append(row)
    return _table(["phase", "scale", "trend", *(_policy(p) for p in policies)], rows)


def reproduced_8a(plain, results_8a) -> str:
    if not results_8a:
        return "8a results not found."
    old = {json.dumps(r["cell"], sort_keys=True): r["tally"] for r in results_8a["results"] if r["kind"] == "plain"}
    same = total = 0
    for r in plain["results"]:
        key = json.dumps(r["cell"], sort_keys=True)
        if key in old:
            total += 1
            same += all(r["tally"][k] == v for k, v in old[key].items())
    return f"{same} of {total} plain cells shared with 8a reproduce 8a's tallies exactly."


def write_tables(out: Path, results_8a_path: Path) -> None:
    plain, rtm, d26 = (load(out / f"exploration_{p}.json") for p in ("plain", "rtm", "d26"))
    selection, holdout = load(out / "selection.json"), load(out / "holdout.json")
    lines = ["# Item 8b tables", "", "Generated by `python -I research/sim/item8b.py report` from the JSON files here; "
             "do not edit by hand. Rates are % of judged cases (95% Wilson interval in brackets) unless stated.", ""]
    lines += [f"- {reproduced_8a(plain, load(results_8a_path))}", ""]
    gap_pick = selection["decision_1_gap"]
    picked = (gap_pick["floor"], gap_pick["ceiling"])
    name = _policy(picked) + (" (Decision 1 pick)" if gap_pick["holders"] else " (closest; NOT selected)")
    lines += ["## Selection on the exploration seeds (`selection.json`)", ""]
    rows = [_pick_row("gap, app-conforming (D8)", gap_pick)]
    rows += [_pick_row(f"gap, best for {v}", r) for v, r in selection["per_variant_gap"].items()]
    gap_null, gap_power = cells(rtm, "rtm_b", 0.0, app=True), cells(rtm, "rtm_b", POWER_EFFECT, app=True)
    rows += [_pick_row(f"gap, {v} at OPEN (8a control)", judge(gap_null, gap_power, v, *run_b.OPEN)) for v in VARIANTS_B]
    rows += [_pick_row("plain, all phases", selection["decision_2_plain"])]
    rows += [_pick_row(f"plain, {p}", r) for p, r in selection["per_phase_plain"].items()]
    lines += _table(PICK_HEADER, rows)
    lines += ["A row with holders 0 shows the CLOSEST candidate (lowest worst upper bound), not a selection.", ""]
    if holdout:
        lines += ["## Hold-out (holdout-8b, run once after `selection.json` was committed)", ""]
        verdicts = confirm(selection, holdout)
        rows = [[name, *_pick_row(name, v)[1:9], "yes" if v["confirmed"] else "NO"]
                for name, v in verdicts.items() if v["confirmed"] is not None]
        lines += _table([*PICK_HEADER[:9], "confirmed"], rows)
        if gap_pick["holders"]:
            lines += _rtm_grid_table(f"Hold-out, app-conforming null, {name}, %", cells(holdout, "rtm_b", 0.0, app=True), picked)
    lines += ["## Gap trigger, app-conforming (Rule 7 on 1-5), long record", ""]
    lines += _rtm_grid_table("False 'effect' at OPEN (8a control): selected, and unselected with the same gap, %",
                             gap_null, run_b.OPEN, unselected=True)
    lines += _rtm_grid_table(f"False 'effect', {name}, %", gap_null, picked)
    for effect in (0.5, 1.0):
        lines += _rtm_grid_table(f"Power, step {effect} latent SD, {name}, %", cells(rtm, "rtm_b", effect, app=True), picked)
    lines += [f"### D26: record from its first point (app-conforming, null): unassessed % / false 'effect' % of judged, "
              f"{name}", ""] + _d26_table(d26, picked)
    lines += _rtm_grid_table(f"D26 run, power at 1 latent SD counting unassessed as not found, {name}, %",
                             cells(d26, "d26_b", 1.0), picked, per_fired=True)
    lines += ["## Sensitivity scenarios (null): worst false 'effect' % over phi, trend and lag (cells above 5%)", ""]
    lines += _sensitivity_table(rtm, [run_b.OPEN, picked])
    plain_pick = selection["decision_2_plain"]
    policies = [run_b.OPEN, picked] + ([] if plain_pick.get("closest_only") else [(plain_pick["floor"], plain_pick["ceiling"])])
    lines += ["## Plain series (no selection): worst false 'effect' % over phi / mean power % at 1 SD", ""]
    lines += _plain_table(plain, policies)
    (out / "tables.md").write_text("\n".join(lines), encoding="utf-8", newline="\n")
