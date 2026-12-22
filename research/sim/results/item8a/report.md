# Item 8a report: CPU benchmark and run (a)

Synthetic data only. Research, not policy: nothing here ratifies a value or proposes a v2 bar
(item 8b). Every number below is from the files in this folder; the full tables, with 95%
Wilson intervals, are in `tables.md` (generated). Plan and seeds were fixed before the run in
`PREREGISTRATION.md` (commit `d3340f0bfbcb509028d3e41c9ed2210d2df5c4a4`, pushed before any run).

Round 2 (after the two reviews of `92a7f05bd44918b8d1a1944b5b9d3fade88d583e`): wording,
scenario labels, the disagreement count and the 8b plan. No result file was re-run or edited;
`tables.md` was regenerated from them to add the disagreement column.

## Pins

- Run commit (HEAD at every run): `d3340f0bfbcb509028d3e41c9ed2210d2df5c4a4`.
- Ruling C twin `ppbf_sim/single_case.py`: unchanged; last commit
  `7f2af5318bf448d6a3aff7704df2ebda0ad82f21`, blob `cbcad7edc95e21cd930bfa270b4bc8993cad651c`.
- Parity suite before each run: 430 passed.
- Seeds: exploration master 2026122201 (run a), confirmation-8a 2026122202 (run once, after),
  benchmark 2026122200; holdout-8b 2026122203 untouched.
- Control: approved v1 lesson bar (5 before, 5 after; dual criterion shift 0.25 SD, alpha 0.05,
  3 immediacy points, trend screen NAP 0.85) and D2's 5, 5, 0.05 for the Mann-Whitney + NAP
  half, whose NAP floor and trend ceiling have no approved value and run open (1e-9, 1 - 1e-9).

## CPU benchmark (D11: this PC, CPU, multiprocessing)

12 logical CPUs, Python 3.14.6, ruling C twin at 5 v 5:

| scale | 1 process | 6 processes | 12 processes |
|---|---|---|---|
| continuous (no ties) | 2,813 /s (356 us each) | 9,566 /s | 12,343 /s (4.4x) |
| whole numbers 1-5 | 6,872 /s (146 us each) | 24,208 /s | 31,089 /s (4.5x) |

Only 5 v 5 was benchmarked; cost grows with phase length (not recorded here). Run (a):
4,320,000 evaluations in 497 s on 12 processes; the confirmation run, 720,000 in 41 s.

## Run (a), plain series (no selection)

- **False "effect" with no trend:** 0.65-1.59% at phi 0 in every phase and scale; it rises with
  autocorrelation to 4.15-6.84% at phi 0.6, above 5% in 12 of 18 phase-and-scale cells (whole
  interval above 5% in 6).
- **Mild trend toward better** (0.1 latent SD per point, no real effect): 3.75-16.41% false
  "effect"; above 5% in 67 of 72 cells. The rate is highest at 8 v 8 and 10 v 10, where the
  same per-point trend adds up to more drift. The open trend ceiling lets these through.
- **Each half alone** (phi 0): Mann-Whitney + NAP 1.83-4.92%, dual criterion 0.68-3.22%,
  ruling C 0.65-1.59%.
- **The two tests disagree more than the reason code shows.** Exactly one test finding an
  effect = `scd_effect + cdc_effect - 2 x effect_supported` (ruling C's effect is both tests'
  effect, so the aggregates give it without a re-run). Null, phi 0: 2.60-4.22% of cases,
  against 2.32-4.07% for the app's `SCD_TESTS_DISAGREE`, which is not emitted when either test
  abstains. Over all 576 plain cells: 543,012 against 387,626; worst cell 884 against 235 of
  2,000 (10 v 10, phi 0.6, trend 0.1, continuous, effect 2 SD). Future runs tally both.
- **Power is low, and the dual criterion sets it.** 5 v 5, phi 0: a 1 SD step is found 14-17%
  of the time, a 2 SD step 47-52%; at 2 SD the Mann-Whitney + NAP half alone finds 74-85%, the
  dual criterion alone 52-54%.
- **NAP floors the data rules out** (smallest NAP seen with exact p <= 0.05): at 5 v 5, 0.84
  with no ties (the D8 fact holds) but **0.80 on both whole-number scales**, so a floor at or
  below 0.80 never bound at 5 v 5 and one between 0.80 and 0.84 can bind once there are ties.
  Longer phases go lower (6 v 6: 0.75 with ties; 10 v 10 on 1-5: 0.65). No floor is proposed.

## Run (a), regression to the mean after a gap fires: D8 UNRESOLVED by 8a

**Scenarios.** Rule 7 on the 1-5 scale is the app-conforming scenario (energy is a 1-5 whole
number), conditional on a load jump at every evaluation: the model has no load gate, which
replaces the pre-registration's wording "independent of the measure". Rule 1 is a
counterfactual established-readiness scenario: the app reads only readiness whose method is
established, and none qualifies today (`readinessProvenance.ts`), so Rule 1 cannot fire live.
The continuous and 1-10 scales are sensitivity scenarios.

No real effect, 5 v 5, 24 conditions (2 rules x 3 scales x 4 phi). "Unselected" is the same
phi and scale with no trigger. "Above 5%" counts point estimates, whole 95% interval above 5% in
brackets.

| variant | lag 0 range | lag 0 above 5% | lag 0 above unselected (point) | lag 3 range | lag 3 above 5% | lag 3 above unselected (point) |
|---|---|---|---|---|---|---|
| include | 2.36-12.22% | 16 (13) | 24 of 24 | 1.62-11.08% | 11 (11) | 24 of 24 |
| exclude_trigger | 0.02-1.40% | 0 | 0 of 24 | 0.23-6.05% | 1 (1) | 1 of 24 |
| exclude_window | 1.01-6.18% | 1 (1) | 16 of 24 | 1.11-8.13% | 7 (5) | 24 of 24 |

Confirmation split (lag 0, held out, run once): include 2.45-12.55%, 16 (13) above 5%;
exclude_trigger 0.05-1.51%, 0; exclude_window 1.31-5.73%, 2 (2), point estimate above
unselected in 15 of 24.

App-conforming scenario (Rule 7, 1-5 scale), %:

| phi | unselected | lag 0: include / exclude_trigger / exclude_window | lag 3: include / exclude_trigger / exclude_window |
|---|---|---|---|
| 0.0 | 0.89 | 3.39 / 0.12 / 1.01 | 2.05 / 0.46 / 1.11 |
| 0.2 | 1.76 | 4.09 / 0.23 / 2.13 | 3.64 / 1.16 / 2.39 |
| 0.4 | 2.92 | 5.10 / 0.43 / 3.05 | 6.47 / 2.41 / 3.98 |
| 0.6 | 4.25 | 5.46 / 0.86 / 3.68 | 8.44 / 4.16 / 5.62 (5.19-6.09) |

- **Reducing selection bias is not controlling Type I error.** Removing the points the rule
  read takes out the selection, but no variant keeps the false rate at or below 5% across the
  whole grid. exclude_window reaches 6.18% at lag 0 (Rule 1, 1-10, phi 0.6) and 8.13% at lag 3
  (Rule 7, continuous, phi 0.6); in the app-conforming scenario it reaches 5.62% (5.19-6.09)
  at lag 3, phi 0.6, whole interval above 5%.
- **"Same as unselected" in round 1 meant only that 95% Wilson intervals overlapped** (18 of
  24 at lag 0). Overlap is not equivalence: exclude_window's point estimate is above the
  unselected rate in 16 of 24 (lag 0), 15 of 24 (confirmation) and 24 of 24 (lag 3). Its
  baseline sits 12-15 points before the after phase; a reviewer's scratch probe (not
  pre-registered; REPORTED, Claude Opus review of round 1) found that gap alone raises false
  effects with no selection (phi 0.6: 8.93% continuous and 7.33% on 1-5, against 5.70% and
  4.31% contiguous), so the lag-0 closeness may be two effects cancelling.
- **exclude_trigger also holds the nominal alpha at lag 0** (0 of 24 above 5%; confirmation
  0.05-1.51%), but its power collapses: a 1 SD effect is found 1.9-9.9% of the time against
  14.0-27.6% unselected. D8's wording says nothing about power. At lag 3 it is above 5% once
  (6.05%).
- **include** fails the nominal alpha in 16 of 24 at lag 0 and 11 of 24 at lag 3; its rate is
  up to about 5x the unselected one (Rule 1, 1-5, phi 0: 4.69% against 0.89%).
- **Status:** D8 ("the variant whose false-'improved' rate holds at the nominal alpha") is
  UNRESOLVED by 8a. exclude_window is the leading candidate, not an approved rule; item 17's
  adapter must not treat this run as authority to declare improvement. Item 17 should keep
  the identities and dates of the readings the trigger used, and must not assume the
  readings between the trigger and delivery are independent of it.

## Assumptions and limits

- 3 readings a week; Rule 7's load jump present at every evaluation (no gate); Rule 1 a
  counterfactual; the trend only toward better, and none in the regression-to-the-mean grid;
  scale constants and points per SD in `ppbf_sim/synth.py` (they set how often a rule fires;
  recheck once real check-ins exist); effects in latent SD before rounding.
- Monitoring starts only where every variant has 5 baseline points, so the share left
  unassessed for a short record (D26) is not measured here.
- One measure, direction "higher is better"; the twin scores both directions by sign.
- Series use the platform's `math` library; bit-identical series on another OS is not promised.

## Run 8b plan (plan only, not a pre-registration)

1. The regression-to-the-mean grid gains a trend of 0, 0.02 and 0.05 latent SD per point.
2. A gapped no-selection comparison: unselected series with the same gap between baseline and
   after phase as each variant, so selection and gap are measured apart.
3. A fourth variant that also drops the readings between the trigger window and delivery.
4. Intermittent load-jump eligibility for Rule 7 (a gate that is not open at every evaluation).
5. The D26 unassessed share: monitoring from the record's first point, counting cases without
   enough history before delivery.
6. NAP floor and trend ceiling evaluated jointly with baseline variant, lag and trend; chosen on
   exploration seeds, confirmed once on the holdout-8b seeds.
7. D8 decided by the nominal alpha first, power as the stated tie-breaker.
