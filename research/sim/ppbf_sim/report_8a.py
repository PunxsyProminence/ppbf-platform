"""results/item8a/tables.md, generated from the committed result files (report.md is written by hand)."""

from __future__ import annotations

import json
from pathlib import Path

from .gap_trigger import VARIANTS
from .run_a import wilson

PHIS = (0.0, 0.2, 0.4, 0.6)
SCALES = ("continuous", "int_1_10", "int_1_5")


def _load(path: Path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def _rate(tally: dict, key: str = "effect_supported", ci: bool = True) -> str:
    low, high = wilson(tally[key], tally["cases"])
    text = f"{100 * tally[key] / tally['cases']:.2f}"
    return f"{text} ({100 * low:.2f}-{100 * high:.2f})" if ci else text


def effects_differ(tally: dict) -> int:
    """Cases where exactly one test found an effect, from the aggregates of any run."""
    return tally["scd_effect"] + tally["cdc_effect"] - 2 * tally["effect_supported"]


def _index(doc, kind):
    out = {}
    for record in doc["results"]:
        if record["kind"] == kind:
            out[tuple(sorted(record["cell"].items()))] = record["tally"]
    return out


def _get(index, **cell):
    return index[tuple(sorted(cell.items()))]


def _table(header, rows) -> list:
    return ["| " + " | ".join(header) + " |", "|" + "---|" * len(header), *("| " + " | ".join(r) + " |" for r in rows), ""]


def _plain_tables(doc) -> list:
    plain, lines = _index(doc, "plain"), []
    phases = [tuple(p) for p in doc["plain_grid"]["phases"]]

    def by_phase(title, key, **fixed):
        rows = [[f"{b} v {t}", scale] + [_rate(_get(plain, baseline=b, treatment=t, phi=phi, scale=scale, **fixed), key)
                                          for phi in PHIS]
                for (b, t) in phases for scale in SCALES]
        lines.extend([f"### {title}", ""] + _table(["phase", "scale", *(f"phi {p}" for p in PHIS)], rows))

    by_phase("False 'effect' (Type I), no trend, % (95% CI)", "effect_supported", trend=0.0, effect=0.0)
    by_phase("False 'effect', mild trend toward better (0.1 latent SD per point), % (95% CI)",
             "effect_supported", trend=0.1, effect=0.0)
    for effect in doc["plain_grid"]["effects"][1:]:
        by_phase(f"Power, step effect {effect} latent SD, no trend, %", "effect_supported", trend=0.0, effect=effect)
    rows = []
    for (b, t) in phases:
        for scale in SCALES:
            tally = dict(_get(plain, baseline=b, treatment=t, phi=0.0, scale=scale, trend=0.0, effect=0.0))
            tally.setdefault("effects_differ", effects_differ(tally))
            rows.append([f"{b} v {t}", scale] + [_rate(tally, k, ci=False) for k in
                        ("scd_effect", "cdc_effect", "effect_supported", "effects_differ", "disagree",
                         "baseline_unstable")])
    lines.extend(["### Each half alone under the null (phi 0, no trend), %", "",
                  "Exactly one test = scd_effect + cdc_effect - 2 x effect_supported (ruling C's effect is "
                  "both tests' effect). SCD_TESTS_DISAGREE is the app's reason code, absent when either "
                  "test abstains.", ""] + _table(
        ["phase", "scale", "Mann-Whitney+NAP", "dual criterion", "ruling C", "exactly one test",
         "SCD_TESTS_DISAGREE", "baseline unstable"], rows))
    rows = []
    for (b, t) in phases:
        row = [f"{b} v {t}"]
        for scale in SCALES:
            naps = [tally["nap_min_when_significant"] for key, tally in plain.items()
                    if (dict(key)["baseline"], dict(key)["treatment"], dict(key)["scale"]) == (b, t, scale)
                    and tally["nap_min_when_significant"] is not None]
            row.append(f"{min(naps):.4f}")
        rows.append(row)
    lines.extend(["### Smallest NAP seen with exact p <= 0.05 (every phi, trend and effect of the phase and scale)", "",
                  "A NAP floor at or below this value never bound in these cells.", ""]
                 + _table(["phase", *SCALES], rows))
    return lines


def _rtm_table(doc, plain, title, effect, lag) -> list:
    index, rows = _index(doc, "rtm"), []
    for trigger in doc["rtm_grid"]["triggers"]:
        for scale in SCALES:
            for phi in PHIS:
                cell = _get(index, trigger=trigger, phi=phi, scale=scale, effect=effect, lag=lag)
                fired = cell[VARIANTS[0]]["cases"] / cell["athletes_drawn"]
                unselected = (_rate(_get(plain, baseline=5, treatment=5, phi=phi, scale=scale, trend=0.0, effect=effect))
                              if plain else "")
                rows.append([trigger, scale, str(phi), f"{100 * fired:.1f}", unselected]
                            + [_rate(cell[v]) for v in VARIANTS])
    return [f"### {title}", ""] + _table(
        ["rule", "scale", "phi", "fired %", "unselected 5 v 5", *VARIANTS], rows)


def write_report(out: Path) -> None:
    results, confirmation, bench = (_load(out / n) for n in ("results.json", "confirmation.json", "benchmark.json"))
    lines = ["# Item 8a tables", "", "Generated by `python -I research/sim/item8a.py report` from the JSON files here; "
             "do not edit by hand. Rates are % of cases, 95% Wilson intervals in brackets.", ""]
    if bench:
        lines += ["### CPU benchmark (ruling C twin, 5 v 5, wall clock)", "",
                  f"Logical CPUs: {bench['logical_cpus']}; Python {bench['pins']['machine']['python']}.", ""]
        lines += _table(["scale", "processes", "evaluations", "seconds", "evaluations/s", "us per evaluation per process"],
                        [[r["scale"], str(r["processes"]), str(r["evaluations"]), str(r["wall_seconds"]),
                          str(r["evaluations_per_second"]), str(r["microseconds_per_evaluation_per_process"])]
                         for r in bench["results"]])
    plain = None
    if results:
        plain = _index(results, "plain")
        lines += _plain_tables(results)
        lines += _rtm_table(results, plain, "Regression to the mean: false 'effect' after a gap fires, delivery at once (lag 0), %", 0.0, 0)
        lines += _rtm_table(results, plain, "Same, delivery 3 points after the rule fired (lag 3), %", 0.0, 3)
        for effect in results["rtm_grid"]["effects"][1:]:
            lines += _rtm_table(results, plain, f"Power after a gap fires, effect {effect} latent SD, lag 0, %", effect, 0)
    if confirmation:
        lines += _rtm_table(confirmation, plain, "Confirmation split (held out from exploration): false 'effect', lag 0, %", 0.0, 0)
    (out / "tables.md").write_text("\n".join(lines), encoding="utf-8", newline="\n")
