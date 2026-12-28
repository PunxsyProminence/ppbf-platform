"""Item 8c: the pre-registered selection rule, its one check on the hold-out, and the tables."""

from __future__ import annotations

import math
from pathlib import Path

from .run_a import wilson
from .run_c import CUTS, LATE_DAYS, SETTINGS, SOON_DAYS, TODAY, VARIANTS, new_tally

SAME_ITEMS = "one item only; which one is not determined, as both items are simulated alike"


def name(variant) -> str:
    items, minimum, cut = variant
    return f"{items}, {minimum}+ check-ins, {cut} points" + (" (today)" if tuple(variant) == TODAY else "")


def adds_up(tally: dict) -> bool:
    """False for counts that break one of these facts, each true of all that ``run_c.add_athlete`` and ``merge`` write:

    - every count is a whole number, never negative, and there is one for each variant or setting;
    - an athlete flagged within 7 days is so within 14, and one flagged within 14 days is flagged at all. A changed
      athlete is read for ``LATE_DAYS`` days only (``run_c.run_chunk``), so there "at all" is "within 14 days";
    - gained and lost are the athletes that only the variant, or only today's rule, finds within 14 days. So today's
      rule gains and loses none against itself;
    - a day without a reading has no flag, and an athlete has at most one flag a day, none before the first;
    - what a stricter variant flags, a looser one flags (``narrower``), and each athlete whom only the looser one finds
      has a day of their own;
    - "either" flags, and can read, what one item or the other does; what both do shrinks as a variant gets stricter.
      An athlete whom both find within 7 days, both find within 14, and at all.

    A wrong tally can still pass, for one when two cells have their counts swapped: only a second run shows that.
    """
    blank = new_tally(tally["watched"])
    if tally.keys() != blank.keys() or any(isinstance(b, list) and len(tally[key]) != len(b) for key, b in blank.items()):
        return False
    if any(type(n) is not int or n < 0 for value in tally.values() for n in (value if isinstance(value, list) else [value])):
        return False
    soon, late, ever, days, gained, lost = (tally[f] for f in ("soon", "late", "ever", "flag_days", "late_gained", "late_lost"))
    watched, today = tally["watched"], late[VARIANTS.index(TODAY)]
    readable = [tally["days"] - tally["unread_days"][v // len(CUTS)] for v in range(len(VARIANTS))]
    shared = {}  # by variant of "either": what both items flag
    for v, variant in enumerate(VARIANTS):
        possible = soon[v] * watched + (late[v] - soon[v]) * (watched - SOON_DAYS) + (ever[v] - late[v]) * (watched - LATE_DAYS)
        if not (soon[v] <= late[v] <= ever[v] <= tally["athletes"] and (ever[v] == late[v] or watched > LATE_DAYS)
                and gained[v] - lost[v] == late[v] - today and gained[v] <= late[v] and lost[v] <= today
                and (variant != TODAY or gained[v] == lost[v] == 0) and ever[v] <= days[v] <= min(readable[v], possible)):
            return False
        for w, looser in enumerate(VARIANTS):
            if narrower(variant, looser) and not (
                    soon[v] <= soon[w] and gained[v] <= gained[w] and lost[v] >= lost[w] and readable[v] <= readable[w]
                    and 0 <= ever[w] - ever[v] <= days[w] - days[v]):
                return False
        if variant[0] == "either":
            energy, soreness = (VARIANTS.index((item, *variant[1:])) for item in ("energy", "soreness"))
            shared[variant] = [f[energy] + f[soreness] - f[v] for f in (soon, late, ever, days)]
            if gained[v] > gained[energy] + gained[soreness] or readable[v] > readable[energy] + readable[soreness]:
                return False
    return all(0 <= both[0] <= both[1] <= both[2] and both[3] >= 0 and all(a <= b for looser in shared if narrower(variant, looser)
                                      for a, b in zip(both, shared[looser])) for variant, both in shared.items())


def narrower(variant: tuple, looser: tuple) -> bool:
    """Whether ``variant`` can flag only where ``looser`` does: no other item, no fewer check-ins, no lower cut."""
    return looser[0] in ("either", variant[0]) and variant[1] >= looser[1] and variant[2] >= looser[2]


def rates(records: list) -> list:
    """Each variant's rates, in ``VARIANTS`` order, with every cell of a kind weighing the same."""
    null = [r for r in records if not r["cell"]["effect"]]
    real = [r for r in records if r["cell"]["effect"]]
    for group in (null, real):  # so that counts compare as rates do
        if len({r["tally"]["athletes"] for r in group}) != 1:
            raise ValueError("cells of one kind must have the same number of athletes")

    def mean(group, field, v):
        return sum(r["tally"][field][v] / r["tally"]["athletes"] for r in group) / len(group)

    out = []
    for v, variant in enumerate(VARIANTS):
        worst = max(null, key=lambda r: r["tally"]["ever"][v] / r["tally"]["athletes"])
        out.append({
            "variant": list(variant),
            "null_counts": {field: [r["tally"][field][v] for r in null] for field in ("ever", "late", "flag_days")},
            "found_count": sum(r["tally"]["late"][v] for r in real),
            "found_minus_today_95": paired_interval([r["tally"] for r in real], v),
            "false_mean": mean(null, "ever", v),
            "false_worst": worst["tally"]["ever"][v] / worst["tally"]["athletes"],
            "false_worst_95": wilson(worst["tally"]["ever"][v], worst["tally"]["athletes"]),
            "false_worst_cell": worst["cell"],
            "false_days": sum(r["tally"]["flag_days"][v] / r["tally"]["days"] for r in null) / len(null),
            "chance_late": mean(null, "late", v),
            "found_soon": mean(real, "soon", v),
            "found_late": mean(real, "late", v),
            "found_late_by": {f"{which} {effect}": mean(group, "late", v)
                              for which in sorted({r["cell"]["changed"] for r in real})
                              for effect in sorted({r["cell"]["effect"] for r in real})
                              if (group := [r for r in real if (r["cell"]["changed"], r["cell"]["effect"]) == (which, effect)])},
        })
    return out


def paired_interval(tallies: list, v: int) -> tuple:
    """95% interval for the mean over cells of (variant minus today), found in 14 days, same athletes."""
    difference = variance = 0.0
    for t in tallies:
        n, gained, lost = t["athletes"], t["late_gained"][v], t["late_lost"][v]
        d = (gained - lost) / n
        difference += d
        variance += ((gained + lost) / n - d * d) / n
    half = 1.959963984540054 * math.sqrt(variance)
    return (difference - half) / len(tallies), (difference + half) / len(tallies)


def beats_today(row: dict, today: dict) -> bool:
    """In every unchanged cell no more athletes flagged in 84 days or in 14, and no more days flagged; and more
    real changes found within 14 days. Whole counts, so a tie is a tie."""
    return (all(a <= b for field in row["null_counts"]
                for a, b in zip(row["null_counts"][field], today["null_counts"][field]))
            and row["found_count"] > today["found_count"])


def select(records: list) -> dict:
    rows = rates(records)
    today = rows[VARIANTS.index(TODAY)]
    better = [r for r in rows if beats_today(r, today)]
    order = sorted(better, key=lambda r: (-r["found_count"], max(r["null_counts"]["ever"]), VARIANTS.index(tuple(r["variant"]))))
    return {"result": "proposed" if order else "nothing proposed", "pick": order[0]["variant"] if order else None,
            "note": SAME_ITEMS if order and order[0]["variant"][0] != "either" else None,
            "beats_today": [r["variant"] for r in order]}


def confirm(selection: dict, records: list) -> dict:
    rows = rates(records)
    pick, today = rows[VARIANTS.index(tuple(selection["pick"]))], rows[VARIANTS.index(TODAY)]
    return {"pick": selection["pick"], "note": selection["note"], "result": "CONFIRMED" if beats_today(pick, today) else "FAILED",
            "pick_rates": pick, "today_rates": today}


def _pct(x: float) -> str:
    return f"{100 * x:.1f}"


def write_tables(out: Path, doc: dict) -> None:
    rows = rates(doc["results"])
    null = [r for r in doc["results"] if not r["cell"]["effect"]]
    lines = ["# Item 8c tables (generated by `item8c.py report`; do not edit)", "",
             f"Run at `{doc['pins']['head']}`. Percent. Unchanged athletes: 12 weeks. Real changes: from the day of the",
             "change. \"By chance\" is the 14-day rate of unchanged athletes, so it is the floor under \"found in 14 days\".",
             "\"Against today\" is found in 14 days minus today's rule, with a 95% interval on the same athletes. The two",
             "items are simulated alike, so a gap between an energy row and its soreness row is chance.",
             "", "| variant | falsely flagged, mean | worst cell (95%) | days flagged | found in 7 days | found in 14 days | against today (95%) | by chance |",
             "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        low, high = r["false_worst_95"]
        less, more = r["found_minus_today_95"]
        lines.append(f"| {name(r['variant'])} | {_pct(r['false_mean'])} | {_pct(r['false_worst'])} ({_pct(low)}-{_pct(high)}) | "
                     f"{_pct(r['false_days'])} | {_pct(r['found_soon'])} | {_pct(r['found_late'])} | "
                     f"{_pct(less)} to {_pct(more)} | {_pct(r['chance_late'])} |")
    kinds = list(rows[0]["found_late_by"])
    lines += ["", "## Found in 14 days, by what changed and by how many points", "",
              "| variant | " + " | ".join(kinds) + " |", "|---|" + "---|" * len(kinds)]
    lines += [f"| {name(r['variant'])} | " + " | ".join(_pct(r["found_late_by"][k]) for k in kinds) + " |" for r in rows]
    lines += ["", "## Falsely flagged within 12 weeks, by cell (either item, 2+ check-ins)", "",
              "| check-ins a week | phi | points per SD | " + " | ".join(f"{c} points" for c in CUTS) + " |",
              "|---|---|---|" + "---|" * len(CUTS)]
    base = SETTINGS.index(TODAY[:2]) * len(CUTS)
    for r in null:
        c, t = r["cell"], r["tally"]
        lines.append(f"| {c['per_week']} | {c['phi']} | {c['spread']} | "
                     + " | ".join(_pct(t["ever"][base + i] / t["athletes"]) for i in range(len(CUTS))) + " |")
    lines += ["", "## Days with too few check-ins to read, unchanged athletes", "",
              "| check-ins a week | " + " | ".join(f"{items}, {minimum}+" for items, minimum in SETTINGS) + " |",
              "|---|" + "---|" * len(SETTINGS)]
    for w in sorted({r["cell"]["per_week"] for r in null}):
        group = [r["tally"] for r in null if r["cell"]["per_week"] == w]
        days = sum(t["days"] for t in group)
        lines.append(f"| {w} | " + " | ".join(_pct(sum(t["unread_days"][s] for t in group) / days) for s in range(len(SETTINGS))) + " |")
    (out / "tables.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
