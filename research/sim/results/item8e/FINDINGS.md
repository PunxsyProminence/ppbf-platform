# Item 8e findings: can a gym's own records tell K?

Synthetic data only. Line numbers without a folder are files in this folder. App lines are on `main` at `f3fb5546`.

## What was asked

K is how many extra chances the gym's rate counts as for each athlete in the recurrence model
(`PREREGISTRATION.md:6-7`). Two ways to estimate it from counts, `moments` and `likelihood`, were compared on
made-up gyms whose true K was known: how often each is within a factor of 2 of it, which gym sizes are enough, what
a wrong K costs, and what happens when athletes' rates do not follow a Beta (`PREREGISTRATION.md:28-32`).

## What the tables show

**Pick.** `moments` was picked on part 1 and **CONFIRMED** on the hold-out: near the true K in 67.7% of cases,
against 67.6% for `likelihood`; `moments` was ahead by 0.09 points (`tables.md:6`, `confirmation.json:3-9`). A small lead means the two are
about as good (`PREREGISTRATION.md:97-99`). Part 2, two kinds of athlete, decides nothing: 69.6% and 65.2%
(`tables.md:18-19`).

**Gym sizes.** A size was called recoverable only if the estimate was near the true K in 90% of gyms or more at
every K and gym rate (`PREREGISTRATION.md:100-103`). **None of the 20 sizes passed, with either estimator**
(`tables.md:27-46`, `:54-73`). At the largest, 80 athletes with 20 chances each, the lowest share is 75.4%
(`moments`, `tables.md:45`) and 74.8% (`likelihood`, `tables.md:72`), both at K 50.

**No usable K** from `moments` in 8.4% of part 1 gyms, from `likelihood` in 10.2% (`tables.md:16-17`).

**Cost of a wrong K**, part 1, all cells:

| K used | error of athletes' rates, points of 100 (`tables.md:161`) | the app's 90% interval holds the true rate (`tables.md:195`) |
|---|---|---|
| `moments` estimate | 9.9 | 81.0% |
| `likelihood` estimate | 9.9 | 79.6% |
| true K | 9.5 | 88.5% |
| true K / 4 | 10.6 | 89.8% |
| true K x 4 | 11.2 | 61.7% |

The two estimate rows include the gyms where no spread was found, scored as K = 500, and estimates outside 0.1 to 500
are moved to the nearer end (`PREREGISTRATION.md:111-112`). Every row leaves out gyms with only hits or only misses
(`PREREGISTRATION.md:90`).

For scale, the error is 14.1 using each athlete's own share and 19.0 using the gym's share for everyone
(`tables.md:161`).

## What it means for the app's model

The model is `apps/web/src/server/pilot/patterns/inference/recurrence.ts:105`, where K is the two prior
pseudo-counts added together (`:120`, `:166`). No approved policy supplies K and nothing live calls the model
(`PREREGISTRATION.md:8-9`). The unwired engine that calls it,
`evaluatePatternCandidate`, "becomes a library or is retired" (OD-2026-12-20-004, D1).

**Findings, in this simulation:** of the two estimators, `moments` was ahead by 0.09 points. At the sizes tried,
neither reached the pre-registered 90% mark at every K. With an estimated K the 90% interval held the true rate
less often than with the true K.

This file sets nothing and proposes no change. App Overwatch routes it.

## What it does not prove

- Nothing about any real gym. The grids are choices (`PREREGISTRATION.md:158`).
- Chances were independent and each athlete's rate stayed the same. Streaks, learning or shared bad days would pull
  K down (`PREREGISTRATION.md:159-160`).
- The prior sits at the gym's own share of hits, so even the true K need not give exactly 90% coverage
  (`PREREGISTRATION.md:161-162`).
- CONFIRMED means the lead held on new gyms in the same cells. It guards against chance only
  (`PREREGISTRATION.md:97-99`).
- Part 1 is the likelihood's own model, so it says nothing about other shapes (`PREREGISTRATION.md:94-96`); part 2
  is one other shape.
- The factor of 2 and the 90% are labels for the report, not app thresholds (`PREREGISTRATION.md:102-103`).
- It covers only the policies listed under "validated domain" (`PREREGISTRATION.md:109-129`).
