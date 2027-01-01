"""Small JavaScript behaviours the twins must copy (used by wellness_trend, load_jumps, baseline).

Only what the golden vectors exercise is copied; each helper says where it stops.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timedelta, timezone

# re.ASCII: \d is 0-9 only. JavaScript reads no other Unicode digit as a number or a date part.
_DECIMAL = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?", re.ASCII)
_ES_DATE_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)", re.ASCII)
# What JavaScript trims from a string before reading it as a number (ECMAScript WhiteSpace and
# LineTerminator). Python's str.strip() uses another set: it trims U+001C-U+001F and U+0085,
# which JavaScript keeps, and keeps U+FEFF, which JavaScript trims.
_JS_WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_DAYS_PER_400_YEARS = 146_097  # the Gregorian calendar repeats exactly every 400 years


def js_number(value) -> float:
    """``Number(value)`` for numbers, null, booleans and plain decimal strings.

    Strings are trimmed with JavaScript's whitespace set and only the digits 0-9 count, as in
    V8 (so "\u0663" is NaN, not 3).

    Gap, pinned by a test: a string that is not a plain decimal reads as NaN here. V8 reads
    ``0x10``, ``0b11``, ``0o7`` and ``Infinity`` (with a sign or without) as numbers. No golden
    vector depends on the gap.
    """
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        text = value.strip(_JS_WHITESPACE)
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
    Only the digits 0-9 count, as in V8. Year 0000 is read as V8 reads it
    (``0000-01-01T00:00:00Z`` is -62167219200000): Python's dates start at year 1, so it is read
    as year 0400 and moved back one whole 400-year calendar cycle (146097 days), which is exact.

    Gaps, pinned by a test (the twin refuses, V8 12.4 in Node 22 accepts):
    - a day past the end of its month, up to 31 (``2026-02-30``): V8 rolls into the next month;
    - a fraction longer than three digits (``.1234``): V8 drops the extra digits;
    - ``24:00:00``: V8 reads the next midnight; here that depends on the Python version (3.14 reads
      it, earlier versions refuse).
    """
    if not isinstance(value, str) or not _ES_DATE_TIME.fullmatch(value):
        return math.nan
    year_zero = value.startswith("0000")
    try:
        moment = datetime.fromisoformat("0400" + value[4:] if year_zero else value)
    except ValueError:
        return math.nan
    delta = moment - _EPOCH
    days = delta.days - (_DAYS_PER_400_YEARS if year_zero else 0)
    return days * 86_400_000 + delta.seconds * 1000 + delta.microseconds // 1000


def js_round(value: float) -> float:
    """``Math.round``: halves go toward +infinity (Python's ``round`` goes to even).

    Written as floor plus a test on the fraction, not ``floor(x + 0.5)``: that sum rounds, so it
    gave 1 for 0.49999999999999994 and moved odd whole numbers above 2**52. A result of zero keeps
    the sign of the input, as in V8 (``Math.round(-0.2)`` is -0); -0 equals 0 and ``number_text``
    and ``to_fixed`` print it without the minus sign, as JavaScript does.
    """
    value = float(value)
    if not math.isfinite(value):
        return value
    floor = math.floor(value)
    rounded = float(floor + (1 if value - floor >= 0.5 else 0))
    return math.copysign(0.0, value) if rounded == 0 else rounded


def iso_from_ms(ms) -> str:
    """``new Date(ms).toISOString()`` for a whole-millisecond instant in years 0001-9999.

    The year is padded to four digits by hand: ``%Y`` leaves it unpadded on some platforms.
    Outside 0001-9999 this raises. JavaScript prints year 0000 as ``0000`` and a signed
    six-digit year (``-000001``, ``+010000``) outside 0000-9999.
    """
    moment = _EPOCH + timedelta(milliseconds=int(ms))
    return f"{moment.year:04d}-{moment:%m-%dT%H:%M:%S}.{int(ms) % 1000:03d}Z"


def number_text(value) -> str:
    """A number as JavaScript prints it in a template string (150.0 is "150").

    Exact only for ordinary sizes: from 1e-4 up to 2**53 in magnitude, and zero. Not exact
    outside that, pinned by a test:
    - above 2**53 Python prints every digit of the whole float (``123456789012345683968``) where
      JavaScript prints the shortest digits that read back the same (``123456789012345680000``);
    - below 1e-4 Python prints an exponent (``1e-05``, ``1e-07``) where JavaScript prints
      ``0.00001`` down to 1e-6 and ``1e-7`` below it;
    - NaN and the infinities print as ``nan`` and ``inf``, not ``NaN`` and ``Infinity``;
    - a Python int above 2**53 prints every digit, where JavaScript has only the nearest float.
    From 1e21 up both print the same exponent form (``1e+21``).
    """
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    return repr(value)


def to_fixed(value, digits: int) -> str:
    """``Number.prototype.toFixed``: the exact binary value, halves going away from zero (V8
    takes the larger n at a tie). Python's ``%.1f`` rounds halves to even, so 0.25 would print
    0.2 where JavaScript prints 0.3.

    As V8: -0 prints without a minus sign ("0.0"), though a negative number that rounds to zero
    keeps it (-0.04 is "-0.0"); NaN and the infinities print as "NaN", "Infinity" and
    "-Infinity"; from 1e21 up the answer is ``String(x)`` in exponent form ("1e+21").
    """
    from decimal import ROUND_HALF_UP, Context, Decimal

    number = float(value)
    if math.isnan(number):
        return "NaN"
    if math.isinf(number):
        return "Infinity" if number > 0 else "-Infinity"
    if abs(number) >= 1e21:
        return repr(number)  # shortest round-trip digits with an exponent, the same text as String(x)
    if number == 0:
        number = 0.0  # drops the sign of -0
    quantum = Decimal(1).scaleb(-digits)
    # The default 28-digit context refuses long answers such as (1e20).toFixed(10).
    quantized = Decimal(number).quantize(quantum, rounding=ROUND_HALF_UP, context=Context(prec=400))
    return format(quantized, "f")  # str() prints zero and tiny values with an exponent ("0E-7")


# ── JavaScript values read from JSON (used by improvement_limits) ──
#
# JSON gives dicts, lists, strings, numbers, booleans and None. A key that is left out is JavaScript's ``undefined``,
# which is not ``null``: ``UNDEFINED`` holds it, so that ``x === null`` and ``x === undefined`` stay two questions.


class _Undefined:
    __slots__ = ()

    def __repr__(self) -> str:
        return "undefined"

    def __bool__(self) -> bool:
        return False


UNDEFINED = _Undefined()


def js_get(value, key):
    """``value[key]``: a key that is not there is ``UNDEFINED``. A list or a string has none of the names read here.

    Reading a key of null or undefined throws a ``TypeError``, as in JavaScript.
    """
    if value is None or value is UNDEFINED:
        raise TypeError(f"Cannot read properties of {'null' if value is None else 'undefined'} (reading '{key}')")
    return value.get(key, UNDEFINED) if isinstance(value, dict) else UNDEFINED


def js_is_object(value) -> bool:
    """``typeof value === 'object' && value !== null``: a list is an object too."""
    return isinstance(value, (dict, list))


def js_is_number(value) -> bool:
    """``typeof value === 'number'``: true and false are not numbers."""
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def js_truthy(value) -> bool:
    """JavaScript truthiness: every object is true, an empty one too (Python reads ``{}`` and ``[]`` as false)."""
    if value is None or value is UNDEFINED or value is False:
        return False
    if js_is_number(value):
        return not (value == 0 or math.isnan(value))
    if isinstance(value, str):
        return value != ""
    return True


def js_strict_equal(a, b) -> bool:
    """``a === b``: true is not 1 (Python's ``True == 1`` is), NaN is not NaN, and objects only equal themselves."""
    if js_is_number(a) and js_is_number(b):
        return a == b
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return a is b


def js_same_value_zero(a, b) -> bool:
    """SameValueZero, as ``Set`` and ``includes`` compare: ``===``, except that NaN equals NaN."""
    if js_is_number(a) and js_is_number(b) and math.isnan(a) and math.isnan(b):
        return True
    return js_strict_equal(a, b)


def js_for_of(value):
    """``for (const x of value)``: a list item by item, text one character at a time; anything else throws a
    ``TypeError``. An object is not iterable to JavaScript, where Python would go through its keys."""
    if isinstance(value, (list, str)):
        return value
    raise TypeError(f"{value!r} is not iterable")


def js_array(value, method: str) -> list:
    """``value.map(...)`` or ``value.filter(...)``: a method only a list has, so text or an object throws a
    ``TypeError``."""
    if isinstance(value, list):
        return value
    raise TypeError(f"{method} is not a function")


def js_trim(text: str) -> str:
    """``String.prototype.trim``: U+FEFF is trimmed and U+001C to U+001F and U+0085 are not (``str.strip`` is the reverse)."""
    return text.strip(_JS_WHITESPACE)
