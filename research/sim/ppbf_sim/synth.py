"""Seeded synthetic single-case series for build item 8 (synthetic data only).

Standard library only. Every draw comes from one ``random.Random(seed)`` and only its
``random()`` method, the one CPython promises to keep stable across versions; normals are
Box-Muller from it here rather than ``random.gauss``, which carries no such promise.

A series is a latent AR(1) process with unit variance, plus an optional linear trend and a
step effect in the treatment phase (both in latent SD units), mapped to a measure scale:
``continuous`` (no ties) or a whole-number scale (ties), like the 1-5 check-in items.
The scale constants are simulation assumptions, not readings of any gym data; scale points per
latent SD set how often a trigger fires, so recheck them once real check-ins exist. Series come
from ``math.log``/``cos``/``sqrt``, so bit-identical series on another OS or libm is not promised.
"""

from __future__ import annotations

import hashlib
import math

# name -> (centre, scale points per latent SD, lowest, highest); None = continuous, no rounding.
SCALES = {
    "continuous": None,
    "int_1_10": (5.5, 1.5, 1, 10),
    "int_1_5": (3.0, 1.0, 1, 5),
}


def derive_seed(*parts) -> int:
    """A 64-bit seed from the master seed and the cell's name: the same on every machine."""
    text = "|".join(str(part) for part in parts)
    return int.from_bytes(hashlib.sha256(text.encode("utf-8")).digest()[:8], "big")


def normal(rng) -> float:
    u1 = rng.random()
    u2 = rng.random()
    return math.sqrt(-2.0 * math.log(1.0 - u1)) * math.cos(2.0 * math.pi * u2)


def latent_ar1(rng, length: int, phi: float) -> list:
    """Stationary AR(1) with unit variance: e[0] ~ N(0,1), e[t] = phi e[t-1] + sqrt(1-phi^2) z."""
    innovation = math.sqrt(1.0 - phi * phi)
    series = []
    previous = 0.0
    for t in range(length):
        z = normal(rng)
        previous = z if t == 0 else phi * previous + innovation * z
        series.append(previous)
    return series


def to_scale(latent: float, scale: str):
    spec = SCALES[scale]
    if spec is None:
        return latent
    centre, points_per_sd, lowest, highest = spec
    return min(highest, max(lowest, math.floor(centre + points_per_sd * latent + 0.5)))


def single_case_series(rng, baseline_len: int, treatment_len: int, phi: float, trend: float,
                       effect: float, scale: str):
    """(baseline, treatment). Trend is per point, centred on the series; effect is a step at treatment."""
    total = baseline_len + treatment_len
    latent = latent_ar1(rng, total, phi)
    centre = (total - 1) / 2
    values = [
        to_scale(latent[t] + trend * (t - centre) + (effect if t >= baseline_len else 0.0), scale)
        for t in range(total)
    ]
    return values[:baseline_len], values[baseline_len:]
