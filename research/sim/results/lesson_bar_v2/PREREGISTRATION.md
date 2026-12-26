# Lesson bar v2: pre-registration (written and merged before any run)

Synthetic data only. Research, not policy: a value this selects is a PROPOSAL. Under D2
(OD-2026-12-20-004) the lesson bar's NAP floor (`minimumNonoverlap`) and baseline-trend ceiling
(`maximumBaselineTrend`) come only from a simulation of the combined verdict, reviewed independently
before they enter an approved bar. Nothing here approves a value or changes the app.

**Seen before writing this:** item 8's published results; how long the code takes; how many synthetic
athletes are drawn for each lesson. No false-effect rate or power from this generator has been looked at.

## What is simulated

A lesson is judged on one rate a session (faults shown / chances), falling, for an athlete picked
because the behaviour is `established`. Item 8b's plain series had neither the rates nor the selection.

- **Session:** log-odds of the fault = start level + SD x (AR(1) noise - trend x session number), less
  a step once the lesson begins. Each chance is a separate draw. SD is 1.0 on the log-odds scale.
- **Selection:** sessions run until the approved `established` counts are met (share 0.9, 7 sessions,
  12 chances, 28 days, not 2 misses running, inside 84 days), within 36 sessions. The lesson begins
  `lag` sessions later, and only if the counts still hold at the last session before it (D23, and App
  Overwatch's SIA-23 answer: the snapshot current when the intervention began). Contexts and observers
  are taken as met.
- **Verdict:** ruling C's twin, unchanged, with the approved v1 numbers (5 and 5 points, shift 0.25 SD,
  alpha 0.05, 3 immediacy points, trend screen 0.85), direction down.

## Decision cells

| factor | values |
|---|---|
| chances a session (ties) | 2, 10 |
| start level (share showing the fault) | 0.90, 0.95 |
| autocorrelation phi | 0, 0.3, 0.6 |
| trend toward better, latent SD a session | 0, 0.02, 0.05 |
| lag, sessions between the tier and the lesson | 0, 3, 5, 8 |
| after points judged | 5, 6, 10 (the same lessons, read at three lengths) |

Two coded sessions a week. No effect: 40,000 lessons a cell. A real effect (a session at the start level
falls to a share of 0.5): 5,000 a cell.

## Candidates

NAP floors 0.80 to 0.98 in steps of 0.02 and trend ceilings 0.9 to 0.2 in steps of 0.1 (item 8b's 80
pairs), each with three baseline rules:

| rule | baseline | must hold over | null cells |
|---|---|---|---|
| `record` | every session in the 84-day window (7 or more) | every lag | 432 |
| `last_5` | the last 5 sessions before the lesson | every lag | 432 |
| `fresh_5` | the last 5, when at least 5 came after the tier was reached | lag 5 and 8 | 216 |

OPEN (no real floor or ceiling) is reported and never selected.

## The rule

1. The false-effect rate of a null cell is `effect_supported` / lessons. A candidate **HOLDS** when every
   null cell of its scope has an upper bound at or below 5%: the one-sided Wilson bound at 0.05 divided by
   the number of null cells (Bonferroni). An abstention counts as no effect.
2. Among holders: highest mean power over the scope's effect cells; then lowest worst null rate; then
   `record`, `last_5`, `fresh_5`; then the lower floor; then the higher ceiling.
3. If none holds, the result is **none supportable**. The closest is reported and nothing is proposed.

**Hold-out, once.** `selection.json` is committed first. The same cells then run on the hold-out seed. The
pick is **CONFIRMED** only if every null cell's two-sided 95% Wilson upper bound is at or below 5%. That is
stricter than item 8b, whose confirmation used point estimates. A failed pick is reported as failed, no
value is proposed, and there is no second hold-out.

## Sensitivity: reported, never changing the pick

32 cells (chances 2 and 10, level 0.90 and 0.95, phi 0 and 0.6, trend 0 and 0.05, lag 0 and 5), then one
change at a time: 5 chances; SD 0.5; level 0.85; trend 0.1; 1 or 3 sessions a week; falls to 0.7 or 0.2;
and the two below. Run after `selection.json` is committed.

- **Repeated looks.** The rate of an effect at any look from 5 to 12 after points. If the worst null cell's
  rate is above 5%, the design document says a lesson must be judged at one look, fixed beforehand.
- **A change of coach** (evidence for keeping `requireSameObserversAndTiming`). The coach after the lesson
  records only 60% of the faults shown, against the first coach's 100%. With half the chances showing the
  fault, that pair has agreement 0.8 and kappa 0.6, exactly the approved calibration bar's floors. 80% is
  run too. If any null cell at 60% is above 5%, the evidence is for keeping the field. If none is, dropping
  it becomes defensible. If no pair is selected, both are read at the closest candidate.

## Seeds

Each chunk of 500 lessons is seeded with the first 8 bytes, big-endian, of
`sha256("<master>|<split>|<cell key>|<chunk>")`, as in items 8a and 8b.

| split | master seed |
|---|---|
| `exploration` | 2026122611 |
| `holdout` | 2026122612 |
| `sensitivity` | 2026122613 |
| `benchmark` (times only) | 2026122610 |

## Checks

The parity suite runs before every run, which refuses on uncommitted code and records HEAD. The twin
judges one lesson in 100 again, in full, under four pairs, and stops the run on any difference. The session
rates, the `established` counts and the engine's own use of both are held to the app by
`golden/lesson_series.json`.

## Assumptions to read the numbers by

- The SD, the levels, the lags, the 36 sessions and the sessions a week are choices, not readings of any
  gym's data. Recheck once real reports exist.
- The trend is linear and only toward better, the direction that can fake an effect.
- Chances inside a session are independent given that session's odds. Every session has the same number.
- The same coach records everything, except in the change-of-coach runs.
- One lesson for one athlete. The labels' demonstrations and staggered starts are not simulated.
- Bit-identical series on another operating system are not promised (`synth.py`).
