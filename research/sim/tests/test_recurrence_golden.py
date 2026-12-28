"""The recurrence twin must give the TypeScript's answers on every golden vector.

Run from the repository root:  python3 -m pytest research/sim
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from golden_compare import make_mismatch  # noqa: E402
from ppbf_sim import recurrence  # noqa: E402

GOLDEN = json.loads((SIM_ROOT / "golden" / "recurrence.json").read_text(encoding="utf-8"))
_strict = make_mismatch(GOLDEN["tolerance"]["relative"], GOLDEN["tolerance"]["absolute"])
_large = make_mismatch(GOLDEN["largeTolerance"]["relative"], GOLDEN["largeTolerance"]["absolute"])
_interval = make_mismatch(GOLDEN["intervalTolerance"]["relative"], GOLDEN["intervalTolerance"]["absolute"])
FUNCTIONS = {
    "logGamma": recurrence.log_gamma,
    "logBeta": recurrence.log_beta,
    "regularizedIncompleteBeta": recurrence.regularized_incomplete_beta,
    "betaQuantile": recurrence.beta_quantile,
    "betaCredibleInterval": recurrence.beta_credible_interval,
    "betaTailAbove": recurrence.beta_tail_above,
}
KINDS = {"TypeError": TypeError, "RangeError": ValueError}


def policy_with(change):
    """``policyWith`` in recurrenceGolden.test.ts: the change laid over the shared policy, one level deep."""
    if change is None:
        return None
    merged = dict(GOLDEN["policy"])
    for key, value in change.items():
        merged[key] = {**merged[key], **value} if isinstance(value, dict) else value
    return merged


def run(case):
    if "args" in case:
        return FUNCTIONS[case["fn"]](*case["args"])
    counts = {"trials": case["trials"], "occurrences": case["occurrences"]}
    return recurrence.assess_recurrence(counts, policy_with(case["change"]))


def mismatch(case, actual):
    """What bisection finds gets the interval tolerance, and shapes above 100,000 the large one: there the last bit
    of a log is magnified. Everything else gets the narrow one."""
    expected = case["expected"]
    if case["fn"] == "regularizedIncompleteBeta" and case["args"][0] > 100_000:
        return _large(expected, actual)
    if case["fn"] in ("betaQuantile", "betaCredibleInterval"):
        return _interval(expected, actual)
    if case["fn"] == "assessRecurrence":
        rest = [{key: value for key, value in side.items() if key != "credibleInterval"} for side in (expected, actual)]
        return _interval(expected["credibleInterval"], actual["credibleInterval"]) or _strict(*rest)
    return _strict(expected, actual)


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[c["id"] for c in GOLDEN["cases"]])
def test_twin_matches_golden(case):
    if "error" in case:
        with pytest.raises((TypeError, ValueError)) as caught:
            run(case)
        assert (type(caught.value), str(caught.value)) == (KINDS[case["kind"]], case["error"])
    else:
        assert mismatch(case, run(case)) is None


def test_the_constants_are_the_typescripts():
    folder = SIM_ROOT.parents[1] / "apps/web/src/server/pilot/patterns/inference"
    source = "".join((folder / name).read_text(encoding="utf-8") for name in ("beta.ts", "recurrence.ts"))
    for name in ("LANCZOS_G", "CONTINUED_FRACTION_MAX_ITERATIONS", "CONTINUED_FRACTION_EPSILON", "TINY",
                 "BISECTION_MAX_ITERATIONS", "BISECTION_TOLERANCE", "TIE_BAND"):
        assert getattr(recurrence, name) == float(re.search(rf"const {name} = ([^;]+);", source)[1])
    listed = re.search(r"LANCZOS_COEFFICIENTS[^=]*= \[([^\]]+)\]", source)[1]
    assert list(recurrence.LANCZOS_COEFFICIENTS) == [float(x) for x in listed.split(",") if x.strip()]


def test_the_comparison_itself_catches_drift():
    case = next(c for c in GOLDEN["cases"] if c["id"] == "promote")
    good = run(case)
    assert mismatch(case, good) is None
    assert mismatch(case, {**good, "posteriorMean": good["posteriorMean"] * (1 + 1e-10)})
    assert mismatch(case, {**good, "verdict": "reject"})
    assert mismatch(case, {**good, "credibleInterval": {**good["credibleInterval"], "lower": good["credibleInterval"]["lower"] + 1e-10}})
