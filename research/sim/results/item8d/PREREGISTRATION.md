# Item 8d pre-registration: how often Rule 7 speaks (to be merged before any run)

Synthetic data only. This run measures and **proposes nothing**. The 2.0x load jump (OD-2026-10-04-012) and
the wellness fall (1.0 point, 2 check-ins, energy or soreness; OD-2026-10-04-015) are the owner's rulings and
do not change.

This is run (c) of the simulation plan, "Rule 7". Rule 7 speaks when training load jumped (Rule 6's test) and
check-in energy or soreness got worse. Run (d) of the plan needs no simulation: its table,
`ruling_c_by_phase.md`, comes from item 8b's committed file and is in this folder already.

**Seen before writing this:** item 8b's published files; how long this code takes; and one thing that follows
from the rules by arithmetic. With three sessions a week, one missing rating leaves 2 of 3, below the 0.75 a
week needs (`RATED_SHARE_MIN`), and one such week in five keeps the load reader silent. So with ratings missing
at random it can be read on 0.9^15 = 21% of days at 10% missing, and on 0.75^15 = 1.3% at 25%. No rate from
this generator has been looked at.

## Questions

1. How often does an athlete whose load and wellness never really changed get a Rule 7 prompt in 12 weeks?
2. When load really jumps and wellness does not, how often is the prompt Rule 7 by chance?
3. When both really happen, how soon does Rule 7 say so?
4. How much of this is lost when ratings are missing?

## What is simulated

- **Wellness:** item 8c's generator (`day_series.py`), 3 check-ins a week on random days, 1 point per latent SD.
- **Load:** three sessions a week on the same days. Load is RPE x minutes: RPE 5 and 30 minutes, times one
  log-normal factor for the whole week, mean 1. Minutes are whole and held to 1-300, the app's own limits.
- **Missing ratings:** each session goes unrated with the same chance. All sessions are attended and completed.
- **A real change** starts on the first watched day and lasts: load times 1.5, 2 or 2.5; energy and soreness
  both worse by 1.0 or 1.5 points before rounding; or both.
- **Reading, once a day** after 35 days of history, as in the app: records, `day_windows.py`'s rows, the
  readers' twins, then `derive_suggestions`. The scorer is compared with that twin on every athlete.
- Unchanged athletes are watched for 84 days, changed ones for 28.

## Cells

| factor | values |
|---|---|
| spread of weekly load (coefficient of variation) | 0.15, 0.3, 0.5 |
| ratings missing | 0, 10%, 25% |
| phi of energy and soreness | 0, 0.3, 0.6 |
| load times | 1 (no change), 1.5, 2, 2.5 |
| wellness worse by | 0 (no change), 1.0, 1.5 points |

27 unchanged cells of 10,000 athletes; 297 changed cells of 2,000.

## Measures

Per cell, then averaged with every cell weighing the same:

- the share of athletes with a load prompt (Rule 6 or 7) and with Rule 7: within 12 weeks when unchanged, and
  within 7, 14 and 28 days after a change;
- the share of days with Rule 7, with wellness down, and with the load reader silent, and the share of athletes
  whose load is never read;
- of athletes with a load prompt within 28 days of a change, the share whose first one is Rule 7;
- the same at load ratios 1.5, 1.75 and 2.5 beside 2.0, for sensitivity only.

**Hold-out, once.** The five unchanged cells where most athletes saw Rule 7 in 12 weeks are run again on the
hold-out seed. The worst of many cells looks worse than it is, so the hold-out figure is the one to quote.
There is no pass or fail.

## Seeds

Each chunk of 250 athletes is seeded with the first 8 bytes, big-endian, of
`sha256("<master>|<split>|<cell key>|<chunk>")`, as in items 8a to 8c.

| split | master seed |
|---|---|
| `benchmark` (times only) | 2026122710 |
| `exploration` | 2026122711 |
| `holdout` | 2026122712 |
| `tiny-exploration`, `tiny-holdout` (trials and tests) | 2026122713 |

## Design calls (AI calls under OD-2026-12-11-005 and OD-2026-12-20-003)

Each needs two AI reviewers to agree. Their answers are in the pull request that adds this file.

| call | picked | other options |
|---|---|---|
| load and wellness | drawn apart, so every Rule 7 prompt without a real change is chance | linked, since hard weeks do tire people; nobody has measured by how much |
| spread of load | one factor for the whole week, 0.15 to 0.5 | a factor per session, which partly cancels within a week |
| training days | three fixed days a week, so every 7 days hold three sessions | random days, which would add to the spread and blur it |
| missing ratings | each session by the same chance | whole weeks missing; athletes who never rate |
| shape of a change | starts at once and lasts | one hard week only; a slow climb |
| which wellness items get worse | both | one item, which item 8c covers |
| hold-out | the five worst unchanged cells, no pass or fail | none; every cell again |

## Assumptions to read the numbers by

- Spreads, missing shares, phi and check-in rate are choices, not readings of any gym's data. Recheck once real
  data exist.
- The four weeks before a lasting jump soon hold it too, so the ratio peaks at about day 7 and then falls.
- No gap is opened, so nothing silences a prompt. In the app, an open or recently closed gap does.
- Rule 1 is off: no readiness method is established (`readinessProvenance.ts`).
- While the comparison waits on ratings the app can show a waiting card instead (`suggestionBoard.ts`). It is
  not simulated: a silent day here means no Rule 6 or 7 prompt.
- No rest marks are simulated, and no athlete trains more or less than three times a week. With four sessions a
  week, one missing rating would leave 3 of 4, which still counts.
- Bit-identical series on another operating system are not promised (`synth.py`).

## Changed since the approved plan (comment 8097215045 on issue 3013)

Before any run: the wellness change is fixed at 1.0 or 1.5 points on both items, and changed athletes are
watched for 28 days; the plan gave neither.
