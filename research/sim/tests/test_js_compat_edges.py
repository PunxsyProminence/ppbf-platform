"""Edge cases of the JavaScript helpers (lane TWINS-1), one test per helper.

Every "V8" value below was read from Node 22.23.2 (V8 12.4) on 2026-12-21: Math.round,
Number.prototype.toFixed, template strings, Date.prototype.toISOString, Number() and Date.parse.
Where the twin still differs from V8 the test says "gap" and pins what the twin does today.

Run from the repository root:  python3 -m pytest research/sim
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))

from ppbf_sim import js_compat  # noqa: E402


def _same(actual: float, expected: float) -> bool:
    """Equal, and the same sign of zero."""
    return actual == expected and math.copysign(1.0, actual) == math.copysign(1.0, expected)


@pytest.mark.parametrize("value,v8", [
    (0.49999999999999994, 0.0),  # floor(x + 0.5) gave 1
    (0.5, 1.0), (1.5, 2.0), (2.5, 3.0), (-1.5, -1.0), (-2.5, -2.0),
    (-0.5000000000000001, -1.0),
    (4503599627370497.0, 4503599627370497.0),  # 2**52 + 1: floor(x + 0.5) gave 2**52 + 2
    (-4503599627370497.0, -4503599627370497.0),
    (4503599627370495.5, 4503599627370496.0), (-4503599627370495.5, -4503599627370495.0),
    (9007199254740991.0, 9007199254740991.0), (-9007199254740991.0, -9007199254740991.0),
    (9007199254740992.0, 9007199254740992.0), (1e300, 1e300),
    (-0.5, -0.0), (-0.2, -0.0), (-0.49999999999999994, -0.0), (-0.0, -0.0), (0.0, 0.0), (0.2, 0.0),
    (math.inf, math.inf), (-math.inf, -math.inf),
])
def test_js_round_is_math_round(value, v8):
    assert _same(js_compat.js_round(value), v8)


def test_js_round_minus_zero_prints_as_javascript_prints_it():
    assert math.isnan(js_compat.js_round(math.nan))
    assert js_compat.js_round(3) == 3.0 and isinstance(js_compat.js_round(3), float)
    # `${Math.round(-0.2)}` is "0" and (-0).toFixed(1) is "0.0".
    assert js_compat.number_text(js_compat.js_round(-0.2)) == "0"
    assert js_compat.to_fixed(js_compat.js_round(-0.2), 1) == "0.0"


@pytest.mark.parametrize("value,digits,v8", [
    (-0.0, 1, "0.0"), (-0.0, 0, "0"), (0, 0, "0"),
    (-0.04, 1, "-0.0"), (-0.05, 1, "-0.1"), (-1e-7, 2, "-0.00"), (1e-7, 2, "0.00"),
    (0.5, 0, "1"), (1.5, 0, "2"), (2.5, 0, "3"), (-2.5, 0, "-3"), (123.456, 0, "123"), (1.005, 2, "1.00"),
    (0.000001, 7, "0.0000010"),
    (1e20, 2, "100000000000000000000.00"),
    (1e20, 10, "100000000000000000000.0000000000"),  # more than 28 digits
    (999999999999999900000.0, 1, "999999999999999868928.0"),  # the largest float below 1e21
    (1e21, 2, "1e+21"), (-1e21, 2, "-1e+21"), (1.2345e22, 2, "1.2345e+22"),
    (1.5e300, 1, "1.5e+300"), (-1.5e300, 0, "-1.5e+300"),
    (math.inf, 1, "Infinity"), (-math.inf, 1, "-Infinity"), (math.nan, 1, "NaN"),
])
def test_to_fixed_is_v8_at_the_edges(value, digits, v8):
    assert js_compat.to_fixed(value, digits) == v8


def test_number_text_is_exact_only_for_ordinary_sizes():
    # Exact: zero, and 1e-4 up to 2**53 in magnitude.
    assert js_compat.number_text(-0.0) == "0"
    assert js_compat.number_text(9007199254740992.0) == "9007199254740992"
    assert js_compat.number_text(1e16) == "10000000000000000"
    assert js_compat.number_text(1e21) == "1e+21" and js_compat.number_text(1e300) == "1e+300"
    assert js_compat.number_text(0.1 + 0.2) == "0.30000000000000004"
    assert js_compat.number_text(0.0001) == "0.0001" and js_compat.number_text(0.00012) == "0.00012"
    # Gap, today's behaviour: V8 prints "123456789012345680000", "0.00001", "1e-7", "NaN" and "Infinity".
    assert js_compat.number_text(123456789012345680000.0) == "123456789012345683968"
    assert js_compat.number_text(0.00001) == "1e-05"
    assert js_compat.number_text(1e-7) == "1e-07"
    assert js_compat.number_text(math.nan) == "nan" and js_compat.number_text(math.inf) == "inf"


def test_iso_from_ms_pads_the_year_to_four_digits():
    assert js_compat.iso_from_ms(-62135596800000) == "0001-01-01T00:00:00.000Z"
    assert js_compat.iso_from_ms(-50000000000000) == "0385-07-25T07:06:40.000Z"
    assert js_compat.iso_from_ms(253402300799999) == "9999-12-31T23:59:59.999Z"
    assert js_compat.iso_from_ms(-1) == "1969-12-31T23:59:59.999Z"
    assert js_compat.iso_from_ms(1.5) == "1970-01-01T00:00:00.001Z"
    assert js_compat.iso_from_ms(-1.5) == "1969-12-31T23:59:59.999Z"
    # Gap, today's behaviour: V8 prints "+010000-01-01T00:00:00.000Z"; the twin raises.
    with pytest.raises(OverflowError):
        js_compat.iso_from_ms(253402300800000)


def test_js_number_and_parse_ms_edges():
    number, parse = js_compat.js_number, js_compat.parse_ms
    # As V8: only 0-9 are digits.
    assert math.isnan(number("\u0663")) and math.isnan(number("\uff11\uff12")) and math.isnan(number("\u0661\u0662"))
    assert math.isnan(parse("\u0662\u0660\u0662\u0666-01-01T00:00:00Z"))
    # As V8: the JavaScript whitespace set is trimmed, and nothing else.
    for trimmed in ("\u00a01\u00a0", "\ufeff1", "\u20281\u2029", "\u30001", "\t\n\v\f\r 1", "\u16801", "\u20001\u200a", "\u202f1\u205f"):
        assert number(trimmed) == 1.0, repr(trimmed)
    for kept in ("\u180e1", "\u00851", "\x1c1", "\x1f1", "\u200b1"):
        assert math.isnan(number(kept)), repr(kept)
    assert number(" ") == 0.0 and number("1.") == 1.0 and number("+.5") == 0.5 and number("-.5e1") == -5.0
    assert number("1e400") == math.inf
    assert math.isnan(number("1e")) and math.isnan(number("1_0")) and math.isnan(number("infinity"))
    # Gap, today's behaviour: V8 reads these as 16, 3, 7, Infinity, -Infinity and Infinity.
    for unread in ("0x10", "0b11", "0o7", "Infinity", "-Infinity", "+Infinity"):
        assert math.isnan(number(unread)), unread

    # As V8.
    assert parse("2024-02-29T00:00:00Z") == 1709164800000
    assert parse("2026-01-01T00:00:00.1Z") == 1767225600100
    assert parse("2026-01-01T00:00:00+23:59") == 1767139260000
    for refused in ("2026-01-01T00:00:00+24:00", "2026-01-01T00:00:60Z", "2026-01-01T24:00:01Z", "2026-13-01T00:00:00Z",
                    "2026-01-32T00:00:00Z", "2026-01-01T00:00:00,123Z", "2026-01-01T00:00:00.Z"):
        assert math.isnan(parse(refused)), refused
    # Gap, today's behaviour (the twin refuses): V8 rolls a day past the month's end into the next
    # month (1772409600000, 1772496000000, 1772323200000, 1777593600000 for these four) ...
    for rolled in ("2026-02-30T00:00:00Z", "2026-02-31T00:00:00Z", "2026-02-29T00:00:00Z", "2026-04-31T00:00:00Z"):
        assert math.isnan(parse(rolled)), rolled
    # ... and drops fraction digits after the third (1767225600123 for all three).
    for long_fraction in ("2026-01-01T00:00:00.1234Z", "2026-01-01T00:00:00.1239Z", "2026-01-01T00:00:00.123456789Z"):
        assert math.isnan(parse(long_fraction)), long_fraction


# Round 2 (review of #2962). V8 values again read from Node 22.23.2 on 2026-12-21. Beyond this pinned
# set, to_fixed was compared with Node for 0-20 digits on 752 values (0, -0, 1e-7 to 1e-20, 5e-324,
# exact binary ties, random magnitudes 1e-22 to 1e20, random bit patterns): 15,792 comparisons, 0 mismatches.
@pytest.mark.parametrize("value,digits,v8", [
    (0.0, 7, "0.0000000"),  # str(Decimal) printed "0E-7"
    (-0.0, 10, "0.0000000000"),  # printed "0E-10"
    (1e-7, 7, "0.0000001"),  # printed "1E-7"
    (-1e-7, 7, "-0.0000001"), (1e-7, 6, "0.000000"), (1e-10, 10, "0.0000000001"),
    (1e-20, 20, "0.00000000000000000001"), (-1e-20, 20, "-0.00000000000000000001"), (1e-20, 19, "0.0000000000000000000"),
    (5e-324, 20, "0.00000000000000000000"), (-5e-324, 20, "-0.00000000000000000000"), (0, 20, "0.00000000000000000000"),
    (5e-8, 7, "0.0000000"), (9.5e-8, 7, "0.0000001"), (2.5e-7, 7, "0.0000002"), (4.5e-13, 12, "0.000000000000"),
    (1e-15, 20, "0.00000000000000100000"), (0.1, 20, "0.10000000000000000555"), (123.456, 20, "123.45600000000000306954"),
    (0.000001, 6, "0.000001"), (-5e-7, 6, "-0.000000"),
])
def test_to_fixed_never_prints_an_exponent_below_1e21(value, digits, v8):
    assert js_compat.to_fixed(value, digits) == v8


def test_parse_ms_reads_year_0000_as_v8_and_iso_from_ms_does_not_print_it():
    parse = js_compat.parse_ms
    assert parse("0000-01-01T00:00:00Z") == -62167219200000
    assert parse("0000-02-29T00:00:00Z") == -62162121600000  # year 0000 is a leap year
    assert parse("0000-12-31T23:59:59.999Z") == -62135596800001
    assert parse("0000-01-01T00:00:00+05:30") == -62167239000000
    assert parse("0000-03-01T12:00:00-23:59") == -62161905660000
    assert parse("0001-01-01T00:00:00+05:00") == -62135614800000  # an instant in year 0000
    assert math.isnan(parse("0000-02-30T00:00:00Z"))  # the day-past-month-end gap; V8: -62162035200000
    # Gap, today's behaviour: V8 prints "0000-01-01T00:00:00.000Z" and, one millisecond earlier,
    # "-000001-12-31T23:59:59.999Z"; the twin raises for both.
    for ms in (-62167219200000, -62167219200001):
        with pytest.raises(OverflowError):
            js_compat.iso_from_ms(ms)


def test_parse_ms_24_00_depends_on_the_python_version():
    # V8 reads 2026-01-01T24:00:00Z as the next midnight, 1767312000000. Not skipped on any version:
    # Python 3.14 reads it the same way, earlier versions refuse it, and each is asserted.
    result = js_compat.parse_ms("2026-01-01T24:00:00Z")
    if sys.version_info >= (3, 14):
        assert result == 1767312000000
    else:
        assert math.isnan(result)
    assert math.isnan(js_compat.parse_ms("2026-01-01T24:00:01Z"))  # V8 refuses this too
