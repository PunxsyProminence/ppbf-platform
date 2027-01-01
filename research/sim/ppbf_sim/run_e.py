"""Item 8e: how well can a gym's own records tell the weight K of a gym prior ("Buhlmann k")?

Synthetic data only; nothing here is ratified, and nothing live uses K today. In the app's recurrence model
(``recurrence.py``, the twin of ``recurrence.ts``) an athlete with n chances keeps a weight K / (K + n) on the gym's
rate, K being the two prior pseudo-counts added together. When true rates differ between athletes with mean m and
variance v, that K is m (1 - m) / v - 1: the variance within an athlete over the variance between athletes.

A made-up gym has athletes with a true rate each and a number of yes/no chances. Two estimators read K from the counts.
Then each athlete is scored with the app's formulas, on the gym's pooled rate and five different Ks.
"""

from __future__ import annotations

import math
import random
import time
from fractions import Fraction
from multiprocessing import Pool

from . import recurrence, run_a, run_c, synth

GRID = {"shapes": ["beta", "two_kinds"], "athletes": [10, 20, 40, 80], "chances": [5, 8, 12, 20, "mixed"],
        "ks": [1, 2, 5, 10, 20, 50], "rates": [0.2, 0.5, 0.8]}
TINY_GRID = {"shapes": ["beta", "two_kinds"], "athletes": [6, 15], "chances": [6, "mixed"], "ks": [3, 30], "rates": [0.4]}  # no real cell
MIXED = (2, 4, 8, 16, 30)  # chances of the 1st, 2nd, ... athlete, over and over: 12 on average
LOWEST, HIGHEST = 0.1, 500.0  # the Ks an athlete is scored with; an estimate outside is moved to the nearer end
MASS = 0.9  # of the credible interval
FACTOR = 2  # "near" the true K: within this factor of it
ESTIMATORS = ("moments", "likelihood")
ARMS = (*ESTIMATORS, "true", "quarter", "four_times")  # which K the athletes are scored with
CHECKED = 5  # athletes of each chunk's first gym that is scored, compared with the twin
STEPS = 24  # of the likelihood's grid over K, from 1,000 down to 0.05
_THETAS = (0.0, *(1 / (1000 * (0.05 / 1000) ** (i / (STEPS - 1))) for i in range(STEPS)))
_GOLDEN = (math.sqrt(5) - 1) / 2


def cells(grid=GRID) -> list:
    return [{"shape": shape, "athletes": athletes, "chances": chances, "k": k, "rate": rate}
            for shape in grid["shapes"] for athletes in grid["athletes"] for chances in grid["chances"]
            for k in grid["ks"] for rate in grid["rates"]]


def _gamma(rng, shape: float) -> float:
    """A gamma draw of scale 1: the two methods of CPython's ``random.gammavariate`` (Cheng 1977 above 1, algorithm GS
    of Kennedy and Gentle up to and including 1, where CPython has an exponential draw at exactly 1: the same
    distribution), restated because only ``random()`` is promised stable across versions."""
    if shape > 1:
        a = math.sqrt(2 * shape - 1)
        while True:
            u = rng.random()
            if not 1e-7 < u < 0.9999999:
                continue
            w = 1 - rng.random()
            v = math.log(u / (1 - u)) / a
            x = shape * math.exp(v)
            z = u * u * w
            r = shape - math.log(4) + (shape + a) * v - x
            if r + 1 + math.log(4.5) - 4.5 * z >= 0 or r >= math.log(z):
                return x
    b = (math.e + shape) / math.e
    while True:
        p = b * rng.random()
        x = p ** (1 / shape) if p <= 1 else -math.log((b - p) / shape)
        u = rng.random()
        if (u <= math.exp(-x)) if p <= 1 else (u <= x ** (shape - 1)):
            return x


def true_rate(rng, shape: str, k: float, rate: float) -> float:
    """One athlete's true rate. Both shapes have mean ``rate`` and variance rate (1 - rate) / (k + 1)."""
    if shape == "beta":
        y, z = _gamma(rng, k * rate), _gamma(rng, k * (1 - rate))
        return y / (y + z)
    pull = 1 / math.sqrt(k + 1)  # two kinds of athlete: a share ``rate`` of them high, the others low
    return rate + (1 - rate) * pull if rng.random() < rate else rate * (1 - pull)


def gym(rng, cell: dict) -> tuple:
    """(true rates, chances, hits) of one gym's athletes."""
    n = [MIXED[i % len(MIXED)] if cell["chances"] == "mixed" else cell["chances"] for i in range(cell["athletes"])]
    rates = [true_rate(rng, cell["shape"], cell["k"], cell["rate"]) for _ in n]
    return rates, n, [sum(rng.random() < p for _ in range(chances)) for p, chances in zip(rates, n)]


def variances(n: list, hits: list) -> tuple:
    """(within, between): the pooled moment estimates as exact fractions, each right on average (a test shows it).

    Athlete i has n_i chances and a share X_i of hits; N is the sum of n_i, and X the gym's pooled share.
    within  = sum n_i X_i (1 - X_i) / sum (n_i - 1)
    between = (sum n_i (X_i - X)^2 - (athletes - 1) within) / (N - sum n_i^2 / N), which can come out negative.
    Whole numbers, so a between of exactly 0 is 0 and not a rounding error above it. Needs two athletes or more.
    """
    if len(n) < 2:
        raise ValueError("The moment estimates need two athletes or more.")
    total, common = sum(n), math.lcm(*n)
    free = total - len(n)
    inside = sum(h * (m - h) * (common // m) for m, h in zip(n, hits))
    spread = sum(h * h * (common // m) for m, h in zip(n, hits)) * total - sum(hits) ** 2 * common
    return (Fraction(inside, common * free),
            Fraction(spread * free - (len(n) - 1) * inside * total, common * free * (total**2 - sum(m * m for m in n))))


def moments(n: list, hits: list) -> float:
    """K = within / between. A between-variance of 0 or less gives no K: infinity, the gym's rate for everyone."""
    within, between = variances(n, hits)
    return float(within / between) if between > 0 else math.inf


def likelihood(n: list, hits: list) -> float:
    """The K of the beta-binomial with the highest likelihood, its mean free; infinity when no spread fits best.

    With theta = 1 / K the log-likelihood is a sum over j of log(m + j theta) for each athlete with more than j hits,
    log(1 - m + j theta) for each with more than j misses, less log(1 + j theta) for each with more than j chances.
    A grid over K finds the best stretch, and a golden-section search the best theta in it.
    """
    longest = max(n)
    yes = [sum(h > j for h in hits) for j in range(longest)]
    no = [sum(m - h > j for m, h in zip(n, hits)) for j in range(longest)]
    all_ = [sum(m > j for m in n) for j in range(longest)]
    yes, no = [(j, c) for j, c in enumerate(yes) if c], [(j, c) for j, c in enumerate(no) if c]
    mean = sum(hits) / sum(n)

    def best(theta):
        """The log-likelihood at ``theta`` and the best mean for it: concave in the mean, so Newton held in a bracket."""
        nonlocal mean
        low, high = 0.0, 1.0
        for _ in range(60):
            slope = bend = 0.0
            for j, c in yes:
                x = 1 / (mean + j * theta)
                slope += c * x
                bend += c * x * x
            for j, c in no:
                x = 1 / (1 - mean + j * theta)
                slope -= c * x
                bend += c * x * x
            low, high = (mean, high) if slope > 0 else (low, mean)
            step = mean + slope / bend
            step = step if low < step < high else (low + high) / 2
            done = abs(step - mean) < 1e-9
            mean = step
            if done:
                break
        return (sum(c * math.log(mean + j * theta) for j, c in yes) + sum(c * math.log(1 - mean + j * theta) for j, c in no)
                - sum(c * math.log(1 + j * theta) for j, c in enumerate(all_)))

    values = [best(theta) for theta in _THETAS]
    top = values.index(max(values))
    low, high = _THETAS[max(0, top - 1)], _THETAS[min(STEPS, top + 1)]
    a, b = high - _GOLDEN * (high - low), low + _GOLDEN * (high - low)
    fa, fb = best(a), best(b)
    while high - low > 1e-5 * high:
        if fa >= fb:
            high, b, fb = b, a, fa
            a = high - _GOLDEN * (high - low)
            fa = best(a)
        else:
            low, a, fa = a, b, fb
            b = low + _GOLDEN * (high - low)
            fb = best(b)
        if high < 1e-6:  # K above a million: no spread
            return math.inf
    theta = (low + high) / 2
    return 1 / theta if best(theta) > values[0] + 1e-9 else math.inf


def score(k: float, rate: float, p: float, n: int, hits: int) -> tuple:
    """(the app's posterior mean, whether the app's credible interval holds the true rate ``p``) for one athlete.

    The interval holds ``p`` when the posterior mass below ``p`` is between its two tails; that takes one incomplete
    beta where finding both ends takes about 80. The app finds its ends to 1e-12, so close to an end, which near a rate
    of 0 or 1 can be a wide range of mass, the interval itself is asked.
    """
    a, b = k * rate + hits, k * (1 - rate) + (n - hits)
    tail = (1 - MASS) / 2
    below = recurrence.regularized_incomplete_beta(a, b, p)
    if min(p, 1 - p) * min(abs(below - tail), abs(below - (1 - tail))) < 1e-10:
        ends = recurrence.beta_credible_interval(a, b, MASS)
        return a / (a + b), ends["lower"] <= p <= ends["upper"]
    return a / (a + b), tail < below < 1 - tail


def policy(k: float, rate: float) -> dict:
    """The only policies this run gives the twin: only the prior varies, the rest is fixed and its answers unread."""
    return {"policyVersion": "sim", "ratifiedByAccountId": "sim", "ratifiedAt": "2026-01-01T00:00:00Z",
            "recurrencePrior": {"priorOccurrences": k * rate, "priorNonOccurrences": k * (1 - rate)},
            "sequentialTest": {"nullRate": 0.2, "alternativeRate": 0.6, "falsePromotionRate": 0.05, "missedPatternRate": 0.2},
            "posteriorWidth": {"credibleMass": MASS, "maximumCredibleWidth": 0.5},
            "stratifiedAttribution": {"concentration": 1, "minimumStratumSize": 1},
            "drift": {"ewmaLambda": 0.3, "cusumSlack": 0.5, "cusumThreshold": 4, "minimumHistorySessions": 2}}


def check_against_the_twin(k: float, rate: float, p: float, n: int, hits: int) -> None:
    twin = recurrence.assess_recurrence({"trials": n, "occurrences": hits}, policy(k, rate))
    low, high = twin["credibleInterval"]["lower"], twin["credibleInterval"]["upper"]
    mean, held = score(k, rate, p, n, hits)
    if abs(mean - twin["posteriorMean"]) > 1e-12 or held != (low <= p <= high):
        raise AssertionError(f"the scorer differs from the twin at K {k}, rate {rate}, {hits} of {n}")


def new_tally() -> dict:
    """Of gyms: ``flat`` had only hits or only misses, so no K and no prior can be read, and count nowhere else but in
    ``gyms``. Per estimator: gyms whose K came out ``under`` half the true one, ``near`` it or ``over`` twice it; and of
    those, with no K (``none``), above ``HIGHEST`` or below ``LOWEST``. ``athletes`` are those of gyms that are not flat.
    ``error_*`` sums (estimate - true rate)^2 in billionths, whole for each chunk so that order cannot matter."""
    return {"gyms": 0, "flat": 0, "athletes": 0, "error_own": 0, "error_gym": 0,
            **{f"{what}_{name}": 0 for name in ESTIMATORS for what in ("under", "near", "over", "none", "high", "low")},
            **{f"{what}_{arm}": 0 for arm in ARMS for what in ("error", "held")}}


def add_gym(tally: dict, errors: dict, cell: dict, rates: list, n: list, hits: list, checked: int = 0) -> None:
    tally["gyms"] += 1
    if sum(hits) in (0, sum(n)):
        tally["flat"] += 1
        return
    true, pooled = cell["k"], sum(hits) / sum(n)
    found = {"moments": moments(n, hits), "likelihood": likelihood(n, hits)}
    for name, k in found.items():
        tally[("under_" if k < true / FACTOR else "over_" if k > true * FACTOR else "near_") + name] += 1
        if k == math.inf or k > HIGHEST or k < LOWEST:
            tally[("none_" if k == math.inf else "high_" if k > HIGHEST else "low_") + name] += 1
    used = {**{name: min(HIGHEST, max(LOWEST, k)) for name, k in found.items()},
            "true": true, "quarter": true / 4, "four_times": true * 4}
    tally["athletes"] += len(n)
    for i, (p, m, h) in enumerate(zip(rates, n, hits)):
        errors["own"] += (h / m - p) ** 2
        errors["gym"] += (pooled - p) ** 2
        for arm, k in used.items():
            mean, held = score(k, pooled, p, m, h)
            errors[arm] += (mean - p) ** 2
            tally[f"held_{arm}"] += held
            if i < checked:
                check_against_the_twin(k, pooled, p, m, h)


def build_tasks(cells_: list, master_seed: int, split: str, gyms: int, chunk: int) -> list:
    return [(cell, master_seed, split, i, min(chunk, gyms - i * chunk)) for cell in cells_ for i in range(math.ceil(gyms / chunk))]


def run_chunk(task):
    """One chunk of one cell, seeded as in 8a, so results do not depend on process count or order."""
    cell, master_seed, split, chunk, gyms = task
    rng = random.Random(synth.derive_seed(master_seed, split, run_a.cell_key("k", cell), chunk))
    tally, errors = new_tally(), dict.fromkeys(("own", "gym", *ARMS), 0.0)
    for _ in range(gyms):
        add_gym(tally, errors, cell, *gym(rng, cell), 0 if tally["athletes"] else CHECKED)
    tally.update({f"error_{name}": round(total * 1e9) for name, total in errors.items()})
    return cell, tally


def run_tasks(tasks: list, processes: int) -> list:
    """One record per cell, sorted by cell key; the same tasks give the same records for any process count."""
    results = {}

    def absorb(cell, tally):
        run_c.merge(results.setdefault(run_a.cell_key("k", cell), {"cell": cell, "tally": new_tally()})["tally"], tally)

    if processes <= 1:
        for task in tasks:
            absorb(*run_chunk(task))
    else:
        with Pool(processes) as pool:
            for out in pool.imap_unordered(run_chunk, tasks, chunksize=1):
                absorb(*out)
    return [results[key] for key in sorted(results)]


def benchmark(process_counts: list, master_seed: int, gyms: int, chunk: int, grid: dict = GRID) -> list:
    """The projected minutes of ``explore`` (``confirm`` runs half as many cells) at each process count. No rate is reported."""
    rows = []
    middle = [grid[f][(len(grid[f]) - 1) // 2] for f in ("ks", "rates")]  # K 5, rate 0.5: each cell stands for 18
    sample = [c for c in cells(grid) if [c["k"], c["rate"]] == middle]
    for processes in process_counts:
        seconds = 0.0
        for cell in sample:
            started = time.perf_counter()
            run_tasks([(cell, master_seed, "benchmark", i, chunk) for i in range(processes)], processes)
            seconds += (time.perf_counter() - started) / (processes * chunk) * gyms * len(cells(grid)) / len(sample)
        rows.append({"processes": processes, "projected_minutes": round(seconds / 60, 1)})
    return rows
