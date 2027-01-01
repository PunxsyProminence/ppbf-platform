"""Python twin of the comparison of the improvement options (SHADOW item 21, slice 2b; design sections 3.2, 3.3, 4.3, 4.5).

Source of truth, in apps/web/src/server/pilot/: ``improvementComparison.ts``, all of it, with ``betaQuantile`` of
``patterns/inference/beta.ts`` (``recurrence.beta_quantile``), ``assessRulingC``, ``assertSingleCaseDesignPolicy`` and
``assertDualCriterionRule`` of ``patterns/inference/singleCase.ts`` (``single_case``), and the five points before and after
of ``APPROVED_ATHLETE_LESSON_V1`` (``improvement_episodes``). Copied line for line; when the TypeScript changes, this
changes to match. ``golden/improvement_comparison.json`` shows that the two agree on every case it holds: agreement on
those inputs, not proof that the comparison is right. Research only: nothing in the app calls it.

Under ``per_session`` with the wider range the scatter is that of the changes round each option's per-session fit
through zero in the band, n_i x sum(n_i x change_i) / sum(n_i^2), pooled as under ``difference``, with m - 1 degrees
of freedom for each, times the same sum(1/n_i^2) / m^2 (App Overwatch, #3242 comment 8275103378); where an option's
pieces in a band have the same sessions the fit is its average change, as under ``difference``; with mixed sessions,
centring on the average would count the sessions' own differences as scatter. The per-session values' own scatter is
not used (App Overwatch, #3005 comment 8260149734). It assumes an episode's own variation adds the same variance to
its change whatever its sessions; the TypeScript's header says why, and what happens when it does not hold.

Parity details that matter:

* Inputs are what ``JSON.parse`` gives: read the file with ``json.loads(text, object_hook=golden_compare.decode,
  parse_int=float)``. Results keep the TypeScript's key names; a count is a Python int.
* Numbers agree within the file's tolerance, not always to the bit. ``log``, ``exp`` and ``log1p`` come from each
  platform's own library, and the beta quantile's bisection stops at a width of 1e-12 (see ``recurrence``): where one
  midpoint lands on the other side, ``tMultiple`` moves, by up to about 5e-10 of itself on the grids tried. Every
  answer, reason, name and yes or no is compared exactly. Where t moves, a bound that close to its figure can move an
  answer, and a difference's low that close to 0 the option named, or the reason none is (see the README).
* ``optionKey`` is JavaScript's ``JSON.stringify``: no spaces, a number as JavaScript prints it (1, not 1.0), and a lone
  surrogate escaped as ``\\udxxx``, which Python's ``json.dumps`` writes raw. Text is sorted by UTF-16 code units, as
  ``Array.prototype.sort`` sorts it, not by code point: an emoji sorts before U+E000.
* Sums are running totals from 0 in the TypeScript's order, and squares are ``d * d``.
* ``values.confidence`` is compared and subtracted as JavaScript does it, after ``Number()``: text " 0.95 " is 0.95,
  null is 0, and a list is read through its text, so [0.9] is 0.9. Text JavaScript reads as hex, binary, octal or
  Infinity reads as NaN here (``js_compat.js_number``); each is 0, a whole number or infinite, refused either way.
  Every other value must be a number. An object with its own ``toString``, as JSON can give, alone or in a list, is
  refused by both, with JavaScript's ``Cannot convert object to primitive value`` there and the setup check's here.
* A bad value or arm raises ``TypeError`` with the TypeScript's message (``COMPARISON_SETUP_INVALID: ...``);
  ``tMultiple``, given df as a number, raises ``ValueError`` where the TypeScript throws a ``RangeError``.
* ``Object.hasOwn`` of a list finds its indexes as JavaScript writes them: settings [x] give x for an id of "0", and
  an id longer than any index is never made a number. A list's length, like a text's characters, has no field to
  read, so it reads as nothing either way.
* The single-case policy and rule go through the ``single_case`` copy and keep its gaps: a ``ratifiedAt`` that only
  JavaScript's ``Date`` reads (``js_compat.parse_ms``) is refused, a policy given as a list is refused with
  ``SCD_POLICY_MISSING`` where the TypeScript names its ``policyVersion``, a rule given as a list with another
  message after ``CDC_RULE_INVALID:``, and a ``policyVersion`` or ``ratifiedByAccountId`` blank to one side's trim
  only (``str.strip`` against ``trim``): U+FEFF alone is refused by the TypeScript and taken here, and U+001C to
  U+001F or U+0085 alone the other way.
"""

from __future__ import annotations

import decimal
import json
import math
import re

from .improvement_episodes import AFTER_POINTS, BEFORE_POINTS
from .js_compat import UNDEFINED, is_integer, js_get, js_is_number, js_number, js_strict_equal, js_trim, js_truthy
from .recurrence import beta_quantile
from .single_case import assert_dual_criterion_rule, assert_single_case_design_policy, assess_ruling_c

ANSWERS = ("not_known", "little_change", "after_worse", "after_better", "either_way")
NOT_KNOWN_REASONS = ("NO_EPISODE_BAR", "RULING_C_ABSTAINED", "SPREAD_ZERO")
ABSTAIN_REASONS = ("INPUT_UNREADABLE", "FEWER_THAN_TWO_OPTIONS", "DIFFERENT_CONDITIONS", "CONFIRM_LIMITS",
                   "BANDS_DISAGREE", "TOO_FEW_EPISODES", "NO_CLEAR_DIFFERENCE")
LIMITS = ("clear", "past_limit", "not_ordered", "confirm_first")
OUT = ("past_limit", "not_ordered")
SETTINGS = ("shown_elsewhere", "practice_only", "not_known")

PHASE_TERM = (1 / BEFORE_POINTS) + (1 / AFTER_POINTS)
TIE = 1e-12
ABSTAINS = ("insufficient_evidence", "baseline_unstable")
MAX_CONFIDENCE = 0.999
_SURROGATE = re.compile("[\ud800-\udfff]")


def _text(value) -> str:
    """``String(value)`` for what JSON gives, inside a list as ``join`` writes it: null is empty there."""
    if value is None or value is UNDEFINED:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if js_is_number(value):
        return _number_text(value) if math.isfinite(value) else "NaN" if math.isnan(value) else "-Infinity" if value < 0 else "Infinity"
    if isinstance(value, list):
        return ",".join(_text(item) for item in value)
    return value if isinstance(value, str) else "[object Object]"


def _to_number(value) -> float:
    """JavaScript's ToNumber, as ``>`` and ``-`` apply it: a list through its text."""
    return js_number(_text(value)) if isinstance(value, list) else js_number(value)


def _finite(value) -> bool:
    """``Number.isFinite``: a number, not NaN or an infinity."""
    return js_is_number(value) and math.isfinite(value)


def _number_text(value: float) -> str:
    """``String(value)`` for a finite number: the shortest digits that read back, placed as Number::toString places them."""
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    parts = decimal.Decimal(repr(abs(float(value)))).as_tuple()
    digits = "".join(map(str, parts.digits)).rstrip("0")
    k = len(digits)
    n = parts.exponent + len(parts.digits)
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * -n + digits
    exponent = f"e{'+' if n - 1 >= 0 else '-'}{abs(n - 1)}"
    return sign + (digits if k == 1 else digits[0] + "." + digits[1:]) + exponent


def _json_text(value) -> str:
    if value is None or value is UNDEFINED:
        return "null"
    if js_is_number(value):
        return _number_text(value) if math.isfinite(value) else "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    return _SURROGATE.sub(lambda m: f"\\u{ord(m.group()):04x}", json.dumps(value, ensure_ascii=False))


def option_key(option) -> str:
    """The key an option is compared by: kind, lineage, version and demand level, as ``JSON.stringify`` writes them."""
    return "[" + ",".join(_json_text(js_get(option, field)) for field in ("kind", "lineage", "version", "demandLevel")) + "]"


def _js_sorted(texts) -> list:
    """``[...texts].sort()``: by UTF-16 code units."""
    return sorted(texts, key=lambda text: text.encode("utf-16-be", "surrogatepass"))


def _mean(values) -> float:
    total = 0
    for value in values:
        total += value
    return total / len(values)


def _pooled(groups, sessions=None):
    """The pooled variance round each group's own mean, and its degrees of freedom (groups of one add nothing).

    Given each value's sessions, round the group's per-session fit through zero instead, n x sum(n x value) / sum(n^2),
    the least squares line through zero; where a group's sessions are all the same that fit is its mean, and the mean's
    own arithmetic is kept.
    """
    squares = 0
    df = 0
    for g, group in enumerate(groups):
        if len(group) < 2:
            continue
        n = None if sessions is None else sessions[g]
        if n is not None and not all(count == n[0] for count in n):
            cross = 0
            square = 0
            for i, value in enumerate(group):
                cross += n[i] * value
                square += n[i] * n[i]
            rate = cross / square
            for i, value in enumerate(group):
                d = value - n[i] * rate
                squares += d * d
        # Readings all the same add nothing: the average of five 1/9s is not exactly 1/9.
        elif not all(value == group[0] for value in group):
            centre = _mean(group)
            for value in group:
                d = value - centre
                squares += d * d
        df += len(group) - 1
    return {"variance": squares / df, "df": df} if df > 0 else None


def t_multiple(df, confidence) -> float:
    """The two-sided Student t multiple: P(|T| > t) = I_{df/(df+t^2)}(df/2, 1/2) = 1 - confidence."""
    if not _to_number(df) > 0 or not (_to_number(confidence) > 0 and _to_number(confidence) < 1):
        raise ValueError("tMultiple needs df > 0 and confidence in (0, 1).")
    x = beta_quantile(df / 2, 0.5, 1 - _to_number(confidence))
    return math.sqrt((df * (1 - x)) / x)


def _ascending(edges) -> bool:
    return isinstance(edges, list) and all(_finite(edge) and (i == 0 or edge > edges[i - 1]) for i, edge in enumerate(edges))


def assert_comparison_setup(values, arms) -> None:
    """A bad value or arm is a caller's bug, not an abstention."""
    def fail(what: str):
        raise TypeError(f"COMPARISON_SETUP_INVALID: {what}")

    confidence = _to_number(js_get(values, "confidence"))
    if not (confidence > 0 and confidence <= MAX_CONFIDENCE):
        fail(f"confidence must be above 0 and at most {MAX_CONFIDENCE}.")
    allowance = js_get(values, "allowance")
    if not (_finite(allowance) and allowance >= 1):
        fail("allowance must be at least 1.")
    least = js_get(values, "minEpisodesPerOption")
    if not (is_integer(least) and least >= 1):
        fail("minEpisodesPerOption must be a whole number, at least 1.")
    edges = js_get(values, "bandEdges")
    if (not js_truthy(edges) or not _ascending(js_get(edges, "sessions")) or not _ascending(js_get(edges, "days"))
            or not _ascending(js_get(edges, "startingLevel"))):
        fail("band edges must be ascending finite numbers.")
    smallest = js_get(values, "smallestChange")
    if smallest is not None and not (_finite(smallest) and smallest > 0):
        fail("smallestChange is null or positive.")
    bar = js_get(values, "episodeBar")
    if bar is not None:
        assert_single_case_design_policy(js_get(bar, "singleCasePolicy"))
        assert_dual_criterion_rule(js_get(bar, "dualCriterionRule"))
    order = js_get(arms, "order")
    if not any(js_strict_equal(order, name) for name in ("difference", "per_session", "pulled")):
        fail("order must be difference, per_session or pulled.")
    pull = js_get(arms, "pull")
    if not (_finite(pull) and pull > 0) if js_strict_equal(order, "pulled") else pull is not None:
        fail("pull (K0) is a positive number for pulled, and null otherwise.")
    if not js_strict_equal(js_get(arms, "range"), "simple") and not js_strict_equal(js_get(arms, "range"), "wider"):
        fail("range must be simple or wider.")


def _band_index(edges, value) -> int:
    return len([edge for edge in edges if edge <= value])


def _answer_of(estimate, reasons: list, values) -> dict:
    if len(reasons) > 0 or estimate is None:
        return {"answer": "not_known", "reasons": reasons, "low": None, "high": None}
    half = t_multiple(estimate["df"], values["confidence"]) * math.sqrt(estimate["variance"])
    low = estimate["value"] - half
    high = estimate["value"] + half
    delta = values["smallestChange"]
    answer = "either_way"
    if delta is not None and low > -delta and high < delta:
        answer = "little_change"
    elif high < 0:
        answer = "after_worse"
    elif low > 0:
        answer = "after_better"
    return {"answer": answer, "reasons": reasons, "low": low, "high": high}


def compare_options(result, standings, settings, values, arms, kind) -> dict:
    assert_comparison_setup(values, arms)
    if not isinstance(kind, str) or len(js_trim(kind)) == 0:
        raise TypeError("COMPARISON_SETUP_INVALID: kind is the one kind ordered.")
    if js_strict_equal(js_get(result, "state"), "unreadable"):
        return {"state": "unreadable", "named": None, "abstain": "INPUT_UNREADABLE", "confirm": [], "unreadable": [],
                "spread": None, "bands": [], "episodes": []}
    usable = [e for e in result["episodes"] if js_truthy(e["usable"])]

    def read(source, key, field, known):
        if source is None or source is UNDEFINED:
            raise TypeError("Cannot convert undefined or null to object")
        given = source[key] if isinstance(source, dict) and key in source else None
        if isinstance(source, list) and isinstance(key, str) and re.fullmatch("0|[1-9][0-9]{0,9}", key):
            given = source[int(key)] if int(key) < len(source) else None
        value = UNDEFINED if given is None or given is UNDEFINED else js_get(given, field)
        return next((k for k in known if js_strict_equal(k, value)), None)

    def setting_of(execution_id):
        return read(settings, execution_id, "standing", SETTINGS)

    spread_fit = _pooled([values_ for e in usable for values_ in (e["beforeValues"], e["afterValues"])])
    spread = spread_fit if spread_fit is not None and spread_fit["variance"] > 0 else None
    bar = values["episodeBar"]
    edges = values["bandEdges"]
    rated = [{
        "episode": e,
        "key": option_key(e["option"]),
        "band": [_band_index(edges["sessions"], e["sessions"]), _band_index(edges["days"], e["daysFirstToLast"]),
                 _band_index(edges["startingLevel"], e["startingLevel"])],
        "perSession": e["change"] / e["sessions"],
        "rulingC": None if bar is None else assess_ruling_c(
            {"baseline": e["beforeValues"], "treatment": e["afterValues"], "direction": result["better"]},
            bar["singleCasePolicy"],
            bar["dualCriterionRule"],
        )["verdict"],
    } for e in usable]

    def band_key(r) -> str:
        return "|".join(str(i) for i in r["band"])

    groups: dict = {}
    for r in rated:
        groups.setdefault(f"{band_key(r)}#{r['key']}", []).append(r)
    grouped = list(groups.values())
    between_change = _pooled([[r["episode"]["change"] for r in g] for g in grouped])
    # (d)'s: round each group's per-session fit through zero (App Overwatch, #3242 comment 8275103378).
    between_fit = _pooled([[r["episode"]["change"] for r in g] for g in grouped], [[r["episode"]["sessions"] for r in g] for g in grouped])

    def estimate(value, reading_term, between, m):
        """The estimate of an average under the range arm: the reading-error figure, or the between-episode one if larger or tied."""
        if spread is None:
            return None
        simple = {"value": value, "variance": spread["variance"] * values["allowance"] * PHASE_TERM * reading_term,
                  "df": spread["df"]}
        if js_strict_equal(arms["range"], "wider") and between is not None and between["variance"] / m >= simple["variance"] * (1 - TIE):
            return {"value": value, "variance": between["variance"] / m, "df": between["df"]}
        return simple

    def not_known(members) -> list:
        return [*(["NO_EPISODE_BAR"] if bar is None else []),
                *(["RULING_C_ABSTAINED"] if any(r["rulingC"] is not None and r["rulingC"] in ABSTAINS for r in members) else []),
                *(["SPREAD_ZERO"] if spread is None else [])]

    # Only the kind ordered is rated from here on; the spread and the scatter above are over every kind.
    of_kind = [r for r in rated if js_strict_equal(r["episode"]["option"]["kind"], kind)]

    # One that cannot be read is in no band's comparison and nothing is named; a limit it has still leaves it out.
    def limit_read(key):
        return read(standings, key, "limit", LIMITS)

    unreadable = _js_sorted([key for key in dict.fromkeys(r["key"] for r in of_kind) if limit_read(key) is None
                             or any(r["key"] == key and setting_of(r["episode"]["executionId"]) is None for r in of_kind)])

    def limit_of(key):
        return None if key in unreadable else limit_read(key)

    # "Not known" is "the same" only when no usable episode, in any band, of an option not past a limit has a known
    # standing: a not_ordered option's word counts (8232384674).
    nothing_known = all(setting_of(r["episode"]["executionId"]) == "not_known" for r in of_kind
                        if limit_of(r["key"]) is not None and limit_read(r["key"]) != "past_limit")
    episodes = []
    for r in of_kind:
        answered = _answer_of(estimate(r["episode"]["change"], 1, between_change, 1), not_known([r]), values)
        episodes.append({"executionId": r["episode"]["executionId"], "option": r["key"], "band": band_key(r),
                         "rulingC": r["rulingC"], **answered,
                         "improvedAfter": answered["answer"] == "after_better" and r["rulingC"] == "effect_supported"})

    band_keys = sorted(dict.fromkeys(band_key(r) for r in of_kind), key=lambda band: tuple(int(i) for i in band.split("|")))
    built = []
    for band in band_keys:
        members = [r for r in of_kind if band_key(r) == band]
        from_numbers = {}
        keys = _js_sorted(dict.fromkeys(r["key"] for r in members))
        options = []
        for key in keys:
            group = [r for r in members if r["key"] == key]
            m = len(group)
            change = _mean([r["episode"]["change"] for r in group])
            shown = estimate(change, 1 / m, between_change, m)
            order = shown
            if js_strict_equal(arms["order"], "per_session"):
                inverse_squares = 0
                for r in group:
                    inverse_squares += 1 / (r["episode"]["sessions"] * r["episode"]["sessions"])
                # The scatter round the fit times sum(1/n^2) / m^2 once estimate divides by m; with one session each, (c)'s exactly.
                scaled = None if between_fit is None else {"variance": between_fit["variance"] * (inverse_squares / m), "df": between_fit["df"]}
                order = estimate(_mean([r["perSession"] for r in group]), inverse_squares / (m * m), scaled, m)
            elif js_strict_equal(arms["order"], "pulled") and shown is not None:
                f = m / (m + arms["pull"])
                order = {"value": f * change, "variance": f * f * shown["variance"], "df": shown["df"]}
            marks = [setting_of(r["episode"]["executionId"]) for r in group]
            setting = (None if None in marks
                       else "shown_elsewhere" if all(mark == "shown_elsewhere" for mark in marks)
                       else "practice_only" if all(mark == "practice_only" for mark in marks) else "not_known")
            from_numbers[key] = _answer_of(shown, [x for x in not_known(group) if x != "RULING_C_ABSTAINED"], values)["answer"]
            options.append({"option": key, "episodes": m, "setting": setting, "change": change, "order": order,
                            **_answer_of(shown, not_known(group), values)})
        out = [key for key in keys if any(limit == limit_read(key) for limit in OUT)]
        compared = [o for o in options if o["option"] not in out and limit_of(o["option"]) is not None]
        unconfirmed = [o["option"] for o in compared if limit_of(o["option"]) == "confirm_first"] if len(compared) >= 2 else []
        too_few = [o["option"] for o in compared if o["episodes"] < values["minEpisodesPerOption"]]
        ordered = [o for o in compared if o["option"] not in unconfirmed]
        differences = []
        for x in ordered:
            for y in ordered:
                if y is x or x["order"] is None or y["order"] is None:
                    continue
                value = x["order"]["value"] - y["order"]["value"]
                # Options take different figures only by rounding at TIE's edge (golden wider-edge-pooling-order); 4.3's smaller df.
                df = min(x["order"]["df"], y["order"]["df"])
                half = t_multiple(df, values["confidence"]) * math.sqrt(x["order"]["variance"] + y["order"]["variance"])
                differences.append({"option": x["option"], "against": y["option"], "value": value, "low": value - half,
                                    "high": value + half, "df": df})
        # Section 5's "unless every compared option is the same"; a not_ordered option's word counts too (8233117649).
        words = {setting_of(r["episode"]["executionId"]) for r in members
                 if any(o["option"] == r["key"] for o in compared) or limit_of(r["key"]) == "not_ordered"}

        def can_be_named(o) -> bool:
            return o["answer"] == "after_better" and o["order"] is not None and (
                o["setting"] == "shown_elsewhere" or (len(words) == 1 and ("not_known" not in words or nothing_known)))

        def beats(x, y) -> bool:
            return any(d["option"] == x["option"] and d["against"] == y["option"] and d["low"] > 0 for d in differences)

        # A short band, or one with fewer than two options to compare, names nothing and cannot make the bands disagree.
        blocked = len(too_few) > 0 or len(compared) < 2

        def leads(x) -> bool:
            return all(y is x or beats(x, y) for y in compared)

        winner = None if blocked else next((x for x in compared if can_be_named(x) and leads(x)), None)
        # What the band would name from its numbers alone, before the practice-only guard and ruling C's abstention.
        leader = None if blocked else next((x for x in compared if x["order"] is not None
                                            and from_numbers.get(x["option"]) == "after_better" and leads(x)), None)
        built.append({"leader": leader["option"] if leader is not None else None, "band": {
            "band": band,
            "options": options,
            "comparable": [o["option"] for o in compared],
            "differences": differences,
            "tooFewEpisodes": too_few,
            "leftOutForLimit": out,
            "unconfirmed": unconfirmed,
            "named": winner["option"] if winner is not None else None,
            "comparedWith": [o["option"] for o in compared if o is not winner] if winner is not None else [],
        }})
    bands = [b["band"] for b in built]

    confirm = _js_sorted(dict.fromkeys(key for b in bands for key in b["unconfirmed"]))
    named = list(dict.fromkeys(b["named"] for b in bands if b["named"] is not None))
    abstain = None
    if len(unreadable) > 0:
        abstain = "INPUT_UNREADABLE"
    elif len({r["key"] for r in of_kind}) < 2:
        abstain = "FEWER_THAN_TWO_OPTIONS"
    elif not any(len(b["options"]) >= 2 for b in bands):
        abstain = "DIFFERENT_CONDITIONS"
    elif len(confirm) > 0:
        abstain = "CONFIRM_LIMITS"
    # A band's named option is always its leader, so leaders that agree name at most one option.
    elif len({b["leader"] for b in built if b["leader"] is not None}) > 1:
        abstain = "BANDS_DISAGREE"
    elif any(len(b["comparable"]) >= 2 and len(b["tooFewEpisodes"]) > 0 for b in bands):
        abstain = "TOO_FEW_EPISODES"
    elif len(named) == 0:
        abstain = "NO_CLEAR_DIFFERENCE"
    return {
        "state": "read",
        "named": named[0] if abstain is None else None,
        "abstain": abstain,
        "confirm": confirm,
        "unreadable": unreadable,
        "spread": spread,
        "bands": bands if abstain is None else [{**b, "named": None, "comparedWith": []} for b in bands],
        "episodes": episodes,
    }
