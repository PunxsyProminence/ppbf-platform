# Item 8b pre-registration (written, committed and pushed before any run)

Synthetic data only. Research, not policy. Any value this run selects is a PROPOSAL: under D2
(OD-2026-12-20-004) the NAP floor and baseline-trend ceiling come only from this simulation and
enter a v2 bar only after independent review and ratification, a later owner or two-AI step.
Nothing here ratifies a value or changes the app.

Rulings applied as given: ruling C (OD-2026-12-20-001: an effect only when the dual criterion and
the Mann-Whitney + NAP test both find one); D2 (5 before, 5 after, alpha 0.05; floor and ceiling
from simulation only), D4 and D25 (OD-2026-12-20-004); D26 (fewer than 5 points = unassessed,
never failed); D8 as reconciled 2026-12-22 (points, not weeks; 5 trigger-measure points before
and 5 after actual delivery; no follow-up schedule; item 17 uses the baseline variant whose
false-"improved" rate holds at the nominal alpha, power the stated tie-breaker); D11 (CPU on
this PC, multiprocessing). Plan source: the "Run 8b plan" in `../item8a/report.md`.

## Seeds and the split

Seed rule unchanged from 8a: each chunk (500 cases) of each cell is seeded with the first 8 bytes,
big-endian, of `sha256("<master>|<split>|<cell key>|<chunk>")`; draws use `random.Random(seed).random()` only.

| split | master seed | used for |
|---|---|---|
| `exploration` | 2026122201 | every exploration run below, and the selection (tuning). The same master as 8a's run (a): an 8b plain cell that is also an 8a cell must reproduce 8a's tallies exactly (a check of the new machinery; the report states the count). |
| `holdout-8b` | 2026122203 | pre-registered in 8a and never used. Run ONCE by `item8b.py confirm`, which refuses unless `selection.json` is committed and unchanged, and refuses if `holdout.json` exists. |
| `confirmation-8a` | 2026122202 | used once in 8a; not used in 8b. |

## The control and the candidates

Control as in 8a: the approved v1 lesson bar (5 before, 5 after, dual criterion shift 0.25 SD,
alpha 0.05, 3 immediacy points, trend screen NAP 0.85) and D2's 5, 5 and 0.05 for the
Mann-Whitney + NAP half, its NAP floor and trend ceiling OPEN (1e-9, 1 - 1e-9).

Candidates, judged jointly with variant, lag, trend and gate:

- NAP floor (`minimumNonoverlap`): 0.80, 0.82, 0.84, 0.86, 0.88, 0.90, 0.92, 0.94, 0.96, 0.98.
- Baseline-trend ceiling (`maximumBaselineTrend`, on |Kendall tau| of the baseline): 0.9, 0.8,
  0.7, 0.6, 0.5, 0.4, 0.3, 0.2.
- 80 pairs. OPEN is reported for reference and is never selected (a v2 bar needs a value).

How: each case is judged once by the unchanged ruling C twin under the control. A floor and a
ceiling act only on the NAP and on |tau|, so each case keeps twice its NAP's improved pairs and
|concordant - discordant| of its baseline, from which the twin's own NAP and |tau| floats are
rebuilt bit for bit (checked on every case; a mismatch stops the run). The verdict under any
candidate is then exact without re-running (`run_b.verdict_under`, the twin's branch order).
Every run also re-judges one case in 100 with the twin itself under four policies (0.80/0.9,
0.88/0.5, 0.96/0.3, OPEN) and stops on any difference. The parity suite gates every run, which
records HEAD.

## Exploration runs

1. **Plain series**, no selection (`exploration_plain.json`): phases 5v5, 6v6, 8v8, 10v10, 5v10,
   10v5; AR(1) phi 0, 0.2, 0.4, 0.6; trend toward better 0, 0.02, 0.05, 0.1 latent SD per point
   (centred on the series, as 8a); scales continuous, whole 1-10, whole 1-5; step effect 0, 0.5,
   1 latent SD. 10,000 series per null cell, 2,000 per effect cell.
2. **Gap trigger, long record** (`exploration_rtm.json`): the rules fire through their twins at 3
   readings a week; first firing in 36 monitored points; monitoring starts where every variant
   has 5 baseline points (as 8a). 10,000 fired athletes per null cell, 2,000 per effect cell.
   - App-conforming scenario: Rule 7's energy decline on the 1-5 scale; load-jump gate 1.0 (open
     at every evaluation, as 8a) or 0.25 (intermittent: each week, 3 readings from the record's
     first, open with probability 0.25, independent of the measure; the rule fires only in an
     open week); phi 0, 0.2, 0.4, 0.6; trend 0, 0.02, 0.05 latent SD per point toward better,
     zero at the first monitored point; delivery lag 0, 3, 6 readings (0, 1, 2 weeks); effect 0,
     0.5, 1.
   - Sensitivity scenarios, null only: Rule 7 on continuous and 1-10, gates 1.0 and 0.25; Rule 1
     (a counterfactual: no readiness method qualifies in the app today) on all three scales, no
     gate; same phi, trend and lag.
   - Baseline variants, each the last 5 pre-delivery readings that remain: `include`;
     `exclude_trigger` (the firing side removed); `exclude_window` (everything the rule read
     removed); NEW `exclude_window_lag` (also the readings between the window and delivery
     removed; equal to `exclude_window` at lag 0).
   - Gapped no-selection comparison, every null cell: an independent series with no trigger,
     judged at the same reading positions with the same removals as each variant
     (`unselected_<variant>`), so the gap and the selection are measured apart.
3. **D26, record from its first point** (`exploration_d26.json`): the app-conforming scenario
   only (both gates, every phi, trend and lag), effect 0 and 1. Monitoring starts at the first
   reading the rule can read (2 older readings, the rule's own minimum); the rule's window is
   clipped at the record's start. A variant with fewer than 5 readings left is unassessed, never
   failed.

Delivery falls between two readings, so no reading straddles it and D25 removes nothing here.

## Decision rules (fixed now)

- A null cell's false-"effect" rate is `effect_supported` / judged cases, with a 95% Wilson interval.
- A candidate **HOLDS** on a scope when every null cell of the scope has its Wilson upper bound at
  or below 5% (strict, against the winner's curse of picking from 80 x 4 candidates).
- **Power** is the mean, over the scope's 1 latent SD cells, of `effect_supported` / fired
  athletes (an unassessed case counts as not found).
- Among holders: highest power; then the lower worst null point estimate; then the variant
  that removes less (include, exclude_trigger, exclude_window, exclude_window_lag); then the
  lower floor; then the higher ceiling. If none holds the result for that scope is "none
  supportable"; the closest candidate (lowest worst upper bound, then power) is reported, not proposed.

**Decision 1 (D8, and the values for gap outcomes, item 17).** Scope: the app-conforming
long-record cells (72 null, 72 at 1 SD). Selects a (variant, floor, ceiling). The best
candidate for each variant is reported beside it.

**Decision 2 (the plain-series values, the lesson bar's use, D2's phase lengths).** Scope:
plain cells at trend 0, 0.02 and 0.05 over all 6 phases, 4 phi and 3 scales (216 null, 216 at
1 SD). Selects a (floor, ceiling). The same rule per phase is reported as secondary.

**Secondary, reported and never deciding:** the D26 unassessed share and rates among judged
cases; the sensitivity scenarios; plain trend 0.1; effect 0.5; the gapped comparison; open-policy
tallies, including both disagreement counts (exactly one test finding an effect, and the app's
`SCD_TESTS_DISAGREE`).

## Confirmation, once

`item8b.py select` reads only the exploration files and writes `selection.json` (Decision 1,
Decision 2 and the per-phase picks). It is committed and pushed before `item8b.py confirm`, which
runs the hold-out seeds once over both decision scopes (null and 1 SD cells). A pick is
CONFIRMED when no hold-out null cell's point estimate exceeds 5%; its hold-out power is
reported. The hold-out file carries every candidate's numbers, but nothing is selected or
re-selected on it. A pick that fails is reported as failed (Decision 1 failing leaves D8
unresolved), and there is no second hold-out.

## Assumptions to read the numbers by

8a's, plus: the trend is linear and only toward better (the direction that can fake an
effect), zero at the first monitored point; the load-jump gate is weekly and independent of the
measure; a short record's windows are clipped at its first reading; Rule 1 is a counterfactual;
the scale constants and points per SD in `synth.py` are assumptions (recheck once real check-ins
exist); bit-identical series on another OS are not promised.
