# Item 8e pre-registration: can a gym's own records tell K? (to be merged before any run)

Synthetic data only. This run may name the better of two ways to estimate K. It **switches nothing on** and sets no
app threshold. It is run (e) of the simulation plan, "Buhlmann k recovery".

In the app's recurrence model, the gym's rate counts as K extra chances for each athlete, so an athlete with n chances
keeps the weight K / (K + n) on it. K is the two prior pseudo-counts added together (`recurrence.ts`, `priorMass`).
Today a policy would have to supply K, no approved policy does, and nothing live calls the model
(OD-2026-12-20-004, D1).

**Why K can be estimated.** If athletes' true rates have mean m and variance v, one yes/no chance varies within an
athlete by m(1 - m) - v on average, and the best weight has K = (m(1 - m) - v) / v. For a Beta(a, b) that is a + b.

**Seen before writing this:** how long the code takes, and checks of the code itself: the drawn rates against their
Beta distribution, and the likelihood search against a brute-force one on 300 made-up gyms. In that last check 33
gyms gave no spread; it was not split by cell. A test also shows both estimators within 10% of K 2 and K 10 in
gyms of 20,000 athletes, far beyond any size below. For the sizes below, no share near the true K, error or coverage has been looked at.

## Questions

1. How often does each estimator give no usable K, and how often a K within a factor of 2 of the true one?
2. Which gym sizes, if any, are enough?
3. What does a wrong K cost: how far off are the athletes' rates, and does the app's 90% credible interval still
   hold the true rate 90% of the time?
4. Does the answer change when true rates do not follow a Beta?

## What is simulated

A gym has a number of athletes, each with a true rate and a number of yes/no chances, all independent.

| factor | values |
|---|---|
| athletes | 10, 20, 40, 80 |
| chances each | 5, 8, 12, 20, or uneven: 2, 4, 8, 16, 30 in turn (12 on average) |
| true K | 1, 2, 5, 10, 20, 50 |
| gym rate m | 0.2, 0.5, 0.8 |
| true rates | part 1: Beta(Km, K(1 - m)); part 2: two kinds of athlete |

In part 2 a share m of athletes has the rate m + (1 - m)/sqrt(K + 1) and the others m - m/sqrt(K + 1). Mean and
variance are those of the Beta, so the true K is the same and only the shape differs. 360 cells a part, 2,000 gyms each.

## The two estimators

With n_i chances and a share X_i of hits for athlete i of I, N the sum of n_i, and X the gym's share of hits:

- **`moments`**: K = within / between, where
  - within = sum n_i X_i (1 - X_i) / sum (n_i - 1)
  - between = (sum n_i (X_i - X)^2 - (I - 1) within) / (N - sum n_i^2 / N)

  Both are right on average, for either part; a test shows it with exact fractions. It is the pooled variance-component
  estimator, not the one that cuts each athlete's part off at 0.
- **`likelihood`**: the K at which a beta-binomial makes the gym's counts most likely, with the mean free as well. It
  looks at K from 0.05 up; above a million it counts as no spread.

**A between-variance of 0 or less gives no K**, and so does a likelihood that is highest with no spread. Athletes then
look alike, K is infinite, and the full weight is on the gym's rate.

**Sources.** Bühlmann, "Experience rating and credibility", 1969, ASTIN Bulletin 5, 157-165; Bühlmann and Straub,
1970, Bulletin of the Swiss Association of Actuaries 70, 111-133. These two references, and the names in the next
sentence, are as the relay read them in the R package actuar 3.3-7 (comment 8097402462 on issue 3013). By that
reading, `man/cm.Rd` calls the pooled estimator, negative values set to 0, "Ohlsson", and the one that cuts each
group's part off first "Bühlmann-Gisler"; so `moments` is meant to be **Ohlsson's**. **UNVERIFIED by this lane:** it has
opened neither the papers nor that file, so the formulas above, not the name, define what is run.

## Measures

Per cell, then averaged with every cell weighing the same:

- shares of all gyms: K **near** the true one (from half to twice it), under, over; no usable K. A gym with only hits
  or only misses has no K and counts against both estimators;
- the error of athletes' rates (root of the mean squared error) and how often the app's 90% credible interval holds
  the true rate, with the prior at the gym's own share of hits and K as estimated by each, the true K, a quarter of it
  and four times it. Beside the errors: each athlete's own share, and the gym's share for all.

Error and coverage leave out gyms with only hits or only misses, since the app refuses a prior with a zero in it.

## Decision rule

1. `select`: the estimator with the higher mean share near the true K over **part 1's** cells of `exploration.json`.
   An exact tie goes to `moments`, the simpler. Part 2 is reported beside it and decides nothing.
2. `confirm`, once: part 1's cells on the hold-out seed. CONFIRMED if the pick is again strictly ahead, else FAILED.
   The lead is printed: a small one means the two are about as good.
3. A gym size is called **recoverable** if the K is near the true one in 90% of gyms or more at every K and gym rate of
   part 1. The table also shows each K. The factor of 2 and the 90% are labels for the report, not app thresholds.

`exploration.json` is committed before `select`, and `selection.json` before `confirm`. A result file is read only if it
holds every cell of its run once and no other, with all its gyms and counts that add up.

## Which policies this run gives the app's model (its validated domain)

- **K from 0.1 to 500.** An estimate outside is moved to the nearer end before athletes are scored; "no K" scores as
  500. It still counts as what it was in the shares, and the report counts how many were moved. The other Ks are 0.25
  to 200.
- **The gym's rate** is a share of hits strictly between 0 and 1, of at most 1,600 chances. So each pseudo-count is at
  least 0.1/1,600 = 0.00006, far above the 5.5e-17 where the interval loses its width, and K plus chances is at most
  530, inside the 1,000 for which the twin is claimed accurate.
- **The sequential test is fixed**: null rate 0.2, alternative 0.6, false promotion 0.05, missed pattern 0.2. The tie
  band is proven for the policies of #3107's grid, not for any decimal (review 8121227199, F-04). This run reads no
  verdict; and a test shows for this one policy, over every count up to 30 chances, that none is within 0.001 of a
  boundary, so the band changes no answer here.
- The scorer uses the app's formulas directly and is compared with the twin on 5 athletes of every 100 gyms.

A result says nothing about policies outside this.

## Seeds

Each chunk of 100 gyms is seeded with the first 8 bytes, big-endian, of `sha256("<master>|<split>|<cell key>|<chunk>")`,
as in items 8a to 8d.

| split | master seed |
|---|---|
| `benchmark` (times only) | 2026122720 |
| `exploration` | 2026122721 |
| `holdout` | 2026122722 |
| `tiny-exploration`, `tiny-holdout` (trials) | 2026122723 |

## Design calls (AI calls under OD-2026-12-11-005 and OD-2026-12-20-003)

Each needs two AI reviewers to agree. Their answers are in the pull request that adds this file.

| call | picked | other options |
|---|---|---|
| estimators | pooled moments; beta-binomial likelihood | moments with each athlete's part cut off at 0; an iterative one; a full Bayesian model, which needs a prior for K |
| "near" | within a factor of 2 | 1.5, or 3; an error on the weight K / (K + n) instead |
| "recoverable" | 90% of gyms at every K and rate, since a gym does not know its own K | 90% on average, which easy Ks could carry; 80% |
| no usable K | counts against the estimator; scored as K = 500 | left out, which would flatter the estimator that fails more often |
| part 2 | two kinds of athlete, same mean and variance | a skewed or a three-kind mix |
| hold-out | part 1 again, whole | none; only some cells |

## Assumptions to read the numbers by

- The grids are choices, not readings of any gym's data. Recheck once real counts exist.
- Chances are independent and an athlete's rate stays the same. Streaks, learning or shared bad days would look like
  spread between athletes and pull K down.
- The prior sits at the gym's own share of hits, which the athlete's own chances are part of. So even the true K need
  not give exactly 90% coverage, least of all in small gyms.
- In part 2 the true rates take two values, so coverage there is of a model that is wrong on purpose.
- Bit-identical draws on another operating system are not promised (`synth.py`).

## Changed since the approved plan (comment 8097215045 on issue 3013)

Before any run: "recoverable" is asked at every K and rate, not on average; the hold-out runs part 1 only, the part the
rule reads; estimates are held to 0.1-500 for scoring; and the policy domain above was added after #3107's review.
