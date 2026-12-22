# Item 8a pre-registration (written and committed before any run)

Synthetic data only. Nothing here ratifies a value; no v2 bar is proposed in 8a (that is 8b).

## Seeds and the split

Master seeds (also in `research/sim/item8a.py`, `MASTER_SEEDS`). Each chunk of each cell is
seeded with the first 8 bytes (big-endian) of `sha256("<master>|<split>|<cell key>|<chunk>")`,
so a result does not depend on the number of processes or the order chunks finish.

| split | master seed | used for |
|---|---|---|
| `benchmark` | 2026122200 | the CPU benchmark only |
| `exploration` | 2026122201 | run (a), every cell below |
| `confirmation-8a` | 2026122202 | run once, after the exploration results are written: the regression-to-the-mean null cells (effect 0, lag 0, both rules, every phi and scale) |
| `holdout-8b` | 2026122203 | held out: no 8a command accepts it; for confirming any value 8b proposes |

## What run (a) measures

Ruling C (`assessRulingC`, twin `ppbf_sim/single_case.py`) with the control: the approved v1
lesson bar (5 before, 5 after; dual criterion shift 0.25 SD, alpha 0.05, 3 immediacy points,
trend screen NAP 0.85) and, by D2, 5, 5 and 0.05 for the Mann-Whitney + NAP half, whose NAP
floor and trend ceiling have no approved value and run open (1e-9 and 1 - 1e-9).

1. **Plain series**, no selection: phases 5v5, 6v6, 8v8, 10v10, 5v10, 10v5; AR(1) phi 0, 0.2,
   0.4, 0.6; trend none or 0.1 latent SD per point toward better; scale continuous, whole
   numbers 1-10, whole numbers 1-5; step effect 0, 0.5, 1, 2 latent SD. 10,000 series per
   null cell, 2,000 per effect cell. Direction "higher is better".
2. **Gap-trigger process** (D8's regression-to-the-mean question): Rule 1 (readiness halves)
   and Rule 7's energy decline, fired by their twins on a stationary series read at 3 points a
   week; the first firing within 36 points; delivery 0 or 3 points later; 5 after points;
   baseline variants `include`, `exclude_trigger`, `exclude_window` (see
   `ppbf_sim/gap_trigger.py`). phi and scale as above; effect 0, 0.5, 1. 10,000 fired
   athletes per null cell, 2,000 per effect cell, each judged under all three variants.

## Primary outcomes, stated before the run

- False "effect" rate (verdict `effect_supported` when the true effect is 0), with a 95% Wilson
  interval, per cell.
- For D8: per rule, scale, phi and lag, each variant's false "effect" rate under the gap-trigger
  process, against the nominal 0.05 and against the same phi and scale with no selection (plain
  5v5). D8's own words decide what is done with it: item 17 uses "the variant whose
  false-'improved' rate holds at the nominal alpha". This run reports; it does not choose.
- Power (`effect_supported` when the effect is above 0) per cell, for each variant too.
- Secondary: each half's rate alone, how often the halves disagree, the abstention share
  (`baseline_unstable`), and the smallest NAP seen with an exact p of 0.05 or less per phase
  length (a NAP floor at or below it never binds).

## Assumptions to read the numbers by

3 readings a week; Rule 7's load jump independent of the measure; the trend only toward
better (the direction that can fake an effect); scales as in `ppbf_sim/synth.py`; monitoring
starts only where every variant has 5 baseline points, so no case is unassessed for want of record.
