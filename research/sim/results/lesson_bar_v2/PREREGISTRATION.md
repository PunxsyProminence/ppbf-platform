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
| after points judged | 5, 6, 7, 8, 9, 10 (the same lessons, read at each length) |

Every length is judged because the dual criterion's binomial step is uneven: it asks for 6 of 6 and 7 of 7,
then only 7 of 8. Nothing is claimed for more than 10 after points.

Two coded sessions a week. No effect: 40,000 lessons a cell. A real effect (a session at the start level
falls to a share of 0.5): 5,000 a cell.

## Candidates

NAP floors 0.80 to 0.98 in steps of 0.02 and trend ceilings 0.9 to 0.2 in steps of 0.1 (item 8b's 80
pairs), each with three baseline rules:

| rule | baseline | must hold over | null cells |
|---|---|---|---|
| `record` | every session in the 84-day window (9 to 25 here) | every lag | 864 |
| `last_5` | the last 5 sessions before the lesson | every lag | 864 |
| `fresh_5` | the last 5, when at least 5 came after the tier was reached | lag 5 and 8 | 432 |

OPEN (no real floor or ceiling) is reported and never selected. `patterns/lessons.ts` judges whatever
readings it is handed, with no window. So whichever rule wins, `record` included, the evaluator has to
build that baseline, and the design document says so as a named condition.

## The rule

1. The false-effect rate of a null cell is `effect_supported` / lessons. A candidate **HOLDS** when every
   null cell of its scope has an upper bound at or below 5%: the one-sided Wilson bound at 0.05 divided by
   the number of null cells (Bonferroni: z 3.855 for 864 cells, 3.682 for 432). An abstention counts as no effect.
2. Among holders: highest mean power over the effect cells at lags 5 and 8, the lags all three rules share;
   then `record`, `last_5`, `fresh_5`; then lowest worst null rate; then the lower floor; then the higher ceiling.
   (`last_5` and `fresh_5` read the same lessons at those lags, so for one pair they always tie on power, and
   the simpler rule wins.)
3. If none holds, the result is **none supportable**: nothing is proposed and no hold-out is run. The closest
   (lowest shared bound, then highest power) is reported.

**Not item 8b's rule.** Item 8b held a candidate to the plain two-sided 95% Wilson upper bound in each cell,
not shared over the cells. This rule is stricter: at 40,000 lessons it allows 1,831 false effects in a cell
(4.58%) with 864 cells, where item 8b's would allow 1,914 (4.79%).

**Why 40,000.** A cell whose true rate is 4.25% holds with chance 0.9994, and 20 such cells all hold with chance
0.987. At 20,000 the limit is 881, and one such cell holds with chance 0.865, under the 0.9 App Overwatch asked for.

**Hold-out, once.** `selection.json` is committed first. The same cells then run on the hold-out seed. The
pick is **CONFIRMED** only if every null cell's two-sided 95% Wilson upper bound is at or below 5%. That is
the bound item 8b selected by; its confirmation used point estimates. A failed pick is reported as failed, no
value is proposed, and there is no second hold-out.

## Ties: reported, deciding nothing

The engine's trend measure is tau-a: a tied pair counts as no trend but stays in the denominator, so ties pull it
toward 0. For no-effect baselines, by chances a session and split into tied (any two sessions with the same rate)
and untied, the selection file gives how many each ceiling refuses by tau-a, and how many the same baselines would
have refused by tau-b, which corrects for ties. Lessons the dual criterion's own trend screen refused are included.
A baseline with every value the same counts as tau-b 0 (tau-b is undefined there); such baselines are among the tied
ones and are also reported as their own count, `flat`.
Untied baselines can occur only with `last_5` or `fresh_5` at 10 chances: 2 chances give three possible rates, and
9 sessions with all-different rates would miss too often to be `established`. So a row with no untied lessons says
nothing about untied series; tau-a against tau-b on the same baselines is the comparison that shows what ties do.
`baseline_unstable` stays in every cell's tally.

## Sensitivity: reported, never changing the pick

32 cells (chances 2 and 10, level 0.90 and 0.95, phi 0 and 0.6, trend 0 and 0.05, lag 0 and 5), then one
change at a time: 5 chances; SD 0.5; level 0.85; trend 0.1; 1 or 3 sessions a week; falls to 0.7 or 0.2;
and the two below. Run after `selection.json` is committed. Read at the pick (or at the closest candidate if
nothing held), over the lags of its baseline rule, as point rates of 40,000 lessons
(5,000 for the two changes with a real effect), at 5 to 10 after points.

- **Repeated looks.** The rate of an effect at any look from 5 to 12 after points, in the 32 unchanged cells.
  If the worst cell's rate is above 5%, the design document says a lesson must be judged at one look, fixed beforehand.
- **A change of coach** (evidence for keeping `requireSameObserversAndTiming`). The coach after the lesson
  records only 60% of the faults shown, against the first coach's 100%. With half the chances showing the
  fault, that pair has agreement 0.8 and kappa 0.6, exactly the approved calibration bar's floors. (Where
  90% of chances show it, the same pair would fail that bar: agreement 0.64, kappa 0.23. So 60% is a worst case.)
  80% is run too and decides nothing. Only cells the same coach keeps at or below 5% count. If the 60% coach
  pushes any of them above 5%, the evidence is for keeping the field. If none, and the same coach kept every
  cell at or below 5%, dropping it becomes defensible. Otherwise there is no evidence either way.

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

The parity suite runs before every run, which refuses on uncommitted code and records HEAD and the hashes of the
code. A result file is read only if it holds exactly its pre-registered cells, each once and in full. Selection,
the hold-out, the sensitivity runs and the readings all refuse if the code or this file changed since the
exploration; selection closes once a hold-out file exists. The twin judges one lesson in 100 again, in full, under four pairs, and stops the run on any difference. The session
rates, the `established` counts and the engine's own use of both are held to the app by
`golden/lesson_series.json`.

## Assumptions to read the numbers by

- The SD, the levels, the lags, the 36 sessions and the sessions a week are choices, not readings of any
  gym's data. Recheck once real reports exist.
- The trend is linear and only toward better, the direction that can fake an effect.
- Chances inside a session are independent given that session's odds. Every session has the same number.
- One recording standard throughout, except in the change-of-coach runs: `established` needs two coaches, taken
  here to record alike.
- At two sessions a week the 28-day span needs 9 sessions, so a 7 or 8-point `record` baseline appears only in the
  one-a-week sensitivity run.
- One lesson for one athlete. The labels' demonstrations and staggered starts are not simulated.
- Bit-identical series on another operating system are not promised (`synth.py`).

## Changed since the approved plan (comment 8095264354 on issue 3013)

All before any run: lags 5 and 8 added, and all four required of `record` and `last_5`; `fresh_5` judged only at 5
and 8; every after length from 5 to 10, not three; so 864 null cells (432 for `fresh_5`), not 216; 40,000 and
5,000 lessons a cell, not 10,000 and 2,000; power compared on the shared lags; a tie on
power goes to the simpler baseline rule before the lower worst rate; the ties report (App Overwatch,
comment 8095628359); the tier must still hold when the lesson starts.
