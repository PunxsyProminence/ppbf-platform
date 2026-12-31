"""Shared comparison for the golden-vector suites: exact for words, flags, nulls and shape; tolerance for numbers."""

from __future__ import annotations

import math


def decode(obj):
    if set(obj) == {"$nonFinite"}:
        return float(obj["$nonFinite"].replace("Infinity", "inf"))
    if set(obj) == {"$minusZero"} and obj["$minusZero"] is True:  # JSON writes -0 as 0; a writer that keeps the sign marks it
        return -0.0
    return obj



def make_mismatch(relative, absolute, signed_zero=False):
    """signed_zero: for a golden file that marks -0, a zero must also have the sign the TypeScript gave it."""
    def mismatch(expected, actual, where="$"):
        """None when equal: exact for words, flags, nulls and shape; tolerance for numbers (NaN equals NaN)."""
        if isinstance(expected, bool) or expected is None or isinstance(expected, str):
            return None if (type(actual) is type(expected) and actual == expected) else f"{where}: {actual!r} != {expected!r}"
        if isinstance(expected, (int, float)):
            if isinstance(actual, bool) or not isinstance(actual, (int, float)):
                return f"{where}: {actual!r} is not a number"
            if isinstance(expected, float) and math.isnan(expected):
                return None if math.isnan(actual) else f"{where}: {actual!r} != NaN"
            if signed_zero and expected == 0 and (actual != 0 or math.copysign(1, actual) != math.copysign(1, expected)):
                return f"{where}: {actual!r} != {expected!r} (the sign of zero)"
            if math.isclose(actual, expected, rel_tol=relative, abs_tol=absolute):
                return None
            return f"{where}: {actual!r} != {expected!r}"
        if isinstance(expected, list):
            if not isinstance(actual, list) or len(actual) != len(expected):
                return f"{where}: {actual!r} != {expected!r}"
            for i, (e, a) in enumerate(zip(expected, actual)):
                found = mismatch(e, a, f"{where}[{i}]")
                if found:
                    return found
            return None
        if isinstance(expected, dict):
            if not isinstance(actual, dict) or set(actual) != set(expected):
                return f"{where}: keys {sorted(actual) if isinstance(actual, dict) else actual!r} != {sorted(expected)}"
            for key in expected:
                found = mismatch(expected[key], actual[key], f"{where}.{key}")
                if found:
                    return found
            return None
        return f"{where}: unexpected golden value {expected!r}"


    return mismatch
