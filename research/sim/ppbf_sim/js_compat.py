"""Small JavaScript behaviours the twins must copy (used by wellness_trend, load_jumps, baseline).

Only what the golden vectors exercise is copied; each helper says where it stops.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timedelta, timezone

_DECIMAL = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?")
_ES_DATE_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)")
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def js_number(value) -> float:
    """``Number(value)`` for numbers, null, booleans and plain decimal strings.

    A string that is not a plain decimal (hex, ``Infinity``, underscores) reads as NaN here.
    JavaScript reads some of those as numbers; every such value is non-finite or refused
    downstream by the functions that use this, and no golden vector depends on the gap.
    """
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        text = value.strip()
        if text == "":
            return 0.0
        return float(text) if _DECIMAL.fullmatch(text) else math.nan
    return math.nan


def is_integer(value) -> bool:
    """``Number.isInteger``: a whole number, as an int or a whole float (3.0)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value) and float(value).is_integer()


def parse_ms(value) -> float:
    """``Date.parse`` in whole milliseconds for a full ECMAScript date-time; NaN otherwise.

    Same limit as single_case: a date alone and other shapes JavaScript accepts read as NaN here.
    """
    if not isinstance(value, str) or not _ES_DATE_TIME.fullmatch(value):
        return math.nan
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return math.nan
    delta = moment - _EPOCH
    return delta.days * 86_400_000 + delta.seconds * 1000 + delta.microseconds // 1000


def js_round(value: float) -> float:
    """``Math.round``: halves go toward +infinity (Python's ``round`` goes to even)."""
    if not math.isfinite(value):
        return value
    return float(math.floor(value + 0.5))


def iso_from_ms(ms) -> str:
    """``new Date(ms).toISOString()`` for a whole-millisecond instant in years 0001-9999."""
    moment = _EPOCH + timedelta(milliseconds=int(ms))
    return f"{moment:%Y-%m-%dT%H:%M:%S}.{int(ms) % 1000:03d}Z"


def number_text(value) -> str:
    """A number as JavaScript prints it in a template string (150.0 is "150")."""
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    return repr(value)


def to_fixed(value, digits: int) -> str:
    """``Number.prototype.toFixed`` for ordinary finite numbers: the exact binary value, halves
    going away from zero (V8 takes the larger n at a tie). Python's ``%.1f`` rounds halves to
    even, so 0.25 would print 0.2 where JavaScript prints 0.3."""
    from decimal import ROUND_HALF_UP, Decimal

    quantum = Decimal(1).scaleb(-digits)
    return str(Decimal(float(value)).quantize(quantum, rounding=ROUND_HALF_UP))
