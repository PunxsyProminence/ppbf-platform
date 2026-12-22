# Item 8a report: CPU benchmark and run (a)

Synthetic data only. Research, not policy: nothing here ratifies a value or proposes a v2 bar
(item 8b). Every number below is from the files in this folder; the full tables, with 95%
Wilson intervals, are in `tables.md` (generated). Plan and seeds were fixed before the run in
`PREREGISTRATION.md` (commit `d3340f0bfbcb509028d3e41c9ed2210d2df5c4a4`, pushed before any run).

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

Cost grows with phase length (10 v 10 continuous about 3 ms per evaluation, one process). Run
(a): 4,320,000 evaluations in 497 s on 12 processes; the confirmation run, 720,000 in 41 s.

## Run (a), plain series (no selection)

- **False "effect" with no trend:** 0.65-1.59% at phi 0 in every phase and scale; it rises with
  autocorrelation to 4.15-6.84% at phi 0.6, above 5% in 12 of 18 phase-and-scale cells (whole
  interval above 5% in 6).
- **Mild trend toward better** (0.1 latent SD per point, no real effect): 3.75-16.41% false
  "effect"; above 5% in 67 of 72 cells. The rate is highest at 8 v 8 and 10 v 10, where the
  same per-point trend adds up to more drift. The open trend ceiling lets these through.
- **Each half alone** (phi 0): Mann-Whitney + NAP 1.83-4.92%, dual criterion 0.68-3.22%,
  ruling C 0.65-1.59%.
- **Power is low, and the dual criterion sets it.** 5 v 5, phi 0: a 1 SD step is found 14-17%
  of the time, a 2 SD step 47-52%; at 2 SD the Mann-Whitney + NAP half alone finds 74-85%, the
  dual criterion alone 52-54%.
- **NAP floors the data rules out** (smallest NAP seen with exact p <= 0.05): at 5 v 5, 0.84
  with no ties (the D8 fact holds) but **0.80 on both whole-number scales**, so a floor at or
  below 0.80 never bound at 5 v 5 and one between 0.80 and 0.84 can bind once there are ties.
  Longer phases go lower (6 v 6: 0.75 with ties; 10 v 10 on 1-5: 0.65). No floor is proposed.

## Run (a), regression to the mean after a gap fires (D8)

Under the gap-trigger process with no real effect, 5 v 5, 24 conditions (2 rules x 3 scales x
4 phi). "Unselected" is the same phi and scale with no trigger.

| variant | lag 0: false "effect" | above 5% | vs unselected (95% CIs) | lag 3: false "effect" |
|---|---|---|---|---|
| include | 2.36-12.22% | 16 of 24 (13 whole CI) | higher in 23 of 24 | 1.62-11.08%; higher in 24 of 24 |
| exclude_trigger | 0.02-1.40% | 0 | lower in 24 of 24 | 0.23-6.05%; lower in 19 |
| exclude_window | 1.01-6.18% | 1 of 24 | same in 18, higher in 4 (at most 1.0 point), lower in 2 | 1.11-8.13%; higher in 10 |

- **include** carries the selection: the false rate is up to about 5x the unselected rate
  (Rule 1, 1-5 scale, phi 0: 4.69% against 0.89%; continuous: 6.79% against 1.59%).
- **exclude_trigger** removes only the firing side, so the baseline left is the side the rule
  compared against, which was selected high. It is far below nominal and loses most power:
  a 1 SD effect is found 1.9-9.9% of the time (unselected 14.0-27.6%).
- **exclude_window** removes everything the rule read and tracks the unselected rate at lag 0,
  with power near it (1 SD: 15.4-24.4%). With a 3-point delivery lag it drifts above the
  unselected rate as phi rises (Rule 7, continuous, phi 0.6: 8.13% against 5.81%): the lag
  points it keeps are still correlated with the low points that fired the rule.
- **Confirmation split** (held out, run once): same pattern. include 2.45-12.55% (16 of 24 above
  5%), exclude_trigger 0.05-1.51%, exclude_window 1.31-5.73% (2 of 24 above 5%).
- D8's rule is "the variant whose false-'improved' rate holds at the nominal alpha". On these
  numbers include does not hold; exclude_window holds at lag 0 except where the unselected
  control itself is near or above 5% (phi 0.6). Which variant item 17 uses is Overwatch's call.

## Assumptions and limits

- 3 readings a week; Rule 7's load jump independent of the measure; the trend only toward
  better; scale constants in `ppbf_sim/synth.py`; effects in latent SD before rounding.
- Monitoring starts only where every variant has 5 baseline points, so the share left
  unassessed for a short record (D26) is not measured here.
- One measure, direction "higher is better"; the twin scores both directions by sign.
