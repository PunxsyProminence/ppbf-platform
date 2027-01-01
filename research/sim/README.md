# SHADOW simulation lane (`research/sim/`)

Python copies ("twins") of SHADOW's algorithms, so they can be run thousands of
times on **synthetic** data to measure false suggestions, detection and
abstention before anyone ratifies a threshold. This is build item 7 of the
SHADOW algorithm lane; the plan is section 8 of the lane's consolidated file
(2026-12-20).

## Rules

- **Synthetic data only.** No athlete, member or gym data comes here, in any
  form. Every series is generated or made up.
- **The TypeScript is the source of truth.** A twin copies the app's function
  line for line. When the app changes, the twin changes to match; a twin is
  never "fixed" on its own.
- **Nothing here changes the app.** Simulation results become proposals with
  their numbers and uncertainty; thresholds change only by ratified policy.
- **Fixture values are not policy.** Policy and rule values in the golden
  vectors are chosen to hit branches and boundaries. None is a ratified number,
  except the approved bars that a golden suite imports from the app and names as approved.

## Golden vectors

`golden/single_case_verdicts.json` holds input and output pairs for the
single-case verdict tests in
`apps/web/src/server/pilot/patterns/inference/singleCase.ts`: the primitives,
Mann-Whitney + NAP (`assessSingleCaseDesign`), the conservative dual criterion
(`conservativeDualCriterion`) and ruling C (`assessRulingC`), including every
verdict, every reason code, refusals, exact-threshold boundaries, ties and a
zero-SD baseline.

The file is written by a jest suite, `singleCaseGolden.test.ts` beside
`singleCase.ts`. In CI that suite fails if the file no longer matches what the
TypeScript computes. After a deliberate change to `singleCase.ts`:

```sh
cd apps/web
PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/patterns/inference/singleCaseGolden
cd ../..
python3 -m pytest research/sim
```

Commit the regenerated file and any twin change together.

Parity shows the twin is the same function on these inputs. It does not show
the function is a good test: measuring that is the simulation's job.

## Running the twins

```sh
python3 -m pip install pytest   # the twins themselves use only the standard library
python3 -m pytest research/sim
```

Words, flags and shape must match exactly. Numbers must match within the
tolerance the golden file states (1e-12); on 2026-12-20 every number matched
bit for bit, and 20,000 seeded random ruling C cases agreed in every field.

**The parity suite must pass before any simulation run** (item 8 and later)
uses the twins, at the commit the run pins.

Twin rules learned the hard way (ChatGPT review of #2925):

- Write squares as `d * d`. V8's `d ** 2` equals `d * d`; CPython's `d ** 2`
  can differ in the last bit, which flipped a point that sits on a criterion
  line until the app got its tie band (`tieBand` in `recurrence.ts`,
  `_tie_band` here). Never add an epsilon the app does not have: that changes
  the algorithm.
- Sum with explicit left-to-right loops, never `sum()` (compensated in 3.12+).
- Treat whole floats (`3.0`) as integers, as JavaScript does.

## Golden vectors, second file (item 7b, first part)

`golden/wellness_load_baseline.json` holds vectors for `readWellnessDeclines`
(`wellnessTrend.ts`), `classifyLoadWeek`, `readLoadWeekCoverage` and
`readLoadJumps` (`weeklySessionLoad.ts`, with CORE-13's ratio) and
`buildPersonalBaselineSnapshot` (`formulas/baseline.ts`, formula MVP-09's stored
baseline, count window and day window). Written by
`apps/web/src/server/pilot/readersGolden.test.ts`; regenerate the same way:

```sh
cd apps/web
PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/readersGolden
cd ../..
python3 -m pytest research/sim
```

The constants these readers use are the code's own; the vectors sit on both
sides of each (the 1.0 shift and its 1e-9 tolerance, two check-ins, the 0.75
rated share, four rest days, three usual weeks, the 8-12 window, the 28-day
strict boundary) and none is ratified here. Twin modules: `wellness_trend.py`,
`load_jumps.py`, `baseline.py`, with `js_compat.py` for `Number()` and `Date.parse`.

Left out on purpose: the snapshot's `calculationKey` (a hash of the inputs) and
`formulaVersion` (read from the registry); identity, not statistics.

## Golden vectors written by the database suites (daily windows)

`ppbf_sim/day_windows.py` turns dated check-ins, sessions, register days and rest marks into
the rows the readers above take. In the app that step is SQL: `getWellnessWindows`
(`wellnessTrend.ts`), `getWeeklySessionLoads` and `getWeeklyLoadCoverage`
(`weeklySessionLoad.ts`). So the real queries write its golden files, on the disposable
database those suites start:

```sh
cd apps/web
PPBF_WRITE_GOLDEN=1 npm run test:migrations:wellness-trend        # golden/wellness_windows.json
PPBF_WRITE_GOLDEN=1 npm run test:migrations:weekly-session-load   # golden/load_windows.json
cd ../..
python3 -m pytest research/sim
```

The cases sit on both sides of the 7, 28 and 35-day edges, the gym's midnight and both
clock changes, and cover averages whose last digit plain division gets wrong, skipped answers, unrated and still-open sessions, register days and rest marks.
Not copied: the organization filter and the `pilot.attendance_reconciled` view, whose answer
(one status per athlete and day) the twin takes as input. These two files allow no tolerance:
the twin must equal the SQL to the last bit.

**What CI runs.** On a pull request the database suites run only when it is not a draft and it
changes a path the classifier counts as a migration path (`isMigrationPath`,
`scripts/ci-classify-paths.mjs`). `research/sim/` is not one. So a pull request that changes only
the twin or a golden file gets the Python check against the committed file, not the SQL. Never edit
these files by hand: regenerate them. The same commands without `PPBF_WRITE_GOLDEN=1` check them.

## Golden vectors, third file (item 7b, part 2)

`golden/baseline_comparison_body_mass.json` holds vectors for
`calculatePersonalBaselineComparison` (`formulas/engine.ts`, formula MVP-09's raw and
standardized change against the baseline: count window and day window with the SD
floor, every refusal in the order the checks run, the short-baseline warning) and
`summarizeBodyMass` (`athleteBodyMass.ts`: the latest weigh-in, the 7-day change, the
largest change inside the window, the flag and its sentence, the correctable entries;
MVP-12's change is the plain difference there). Written by
`apps/web/src/server/pilot/baselineBodyMassGolden.test.ts` the same way
(`PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/baselineBodyMassGolden`). The body-mass
vectors start from the rows the SQL returns (`./db` is mocked), so the query itself is
not covered. Twins: `baseline_comparison.py`, `body_mass.py`; the shared comparison
used by the new suite is `tests/golden_compare.py`.

## Golden vectors, fourth file (item 7b, part 3)

`golden/progression_rules.json` holds vectors for `deriveSuggestions`
(`progressionSuggestions.ts`), the pure evaluation of Progression Intelligence's seven
rules over already-fetched aggregates: readiness falling, training days dropping, stalled
assignments, failed transfer, unresolved competition loss, load jumped, and load up with
wellness down. It covers each rule's firing edge on both sides, the silences (an open gap,
a gap closed inside or just before the rule's window, a gap closed on the day of the
evidence), the rules that speak instead of another (Rule 7 for Rules 1 and 6; Rule 2 for
Rule 3), plural wording, JavaScript's `toFixed` ties and `Math.round` halves, and the order
of a mixed board. Written by `apps/web/src/server/pilot/progressionRulesGolden.test.ts`
(`PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/progressionRulesGolden`); twin:
`progression_rules.py`, with `to_fixed` added to `js_compat.py`. The load-jump and wellness
readings Rules 6 and 7 consume are covered by the part 1 file; the queries that fetch the
aggregates are not.

## Golden vectors, fifth file (item 17)

`golden/gap_outcome_baselines.json` holds the baseline and after points the app's gap
outcome adapter (`gapOutcome.ts`, D8) picks for Rule 7 on made-up 3-a-week series, checked against
`baselines_b`'s `exclude_trigger` variant. Written by
`apps/web/src/server/pilot/gapOutcome.test.ts` (`PPBF_WRITE_GOLDEN=1 npx jest
src/server/pilot/gapOutcome`). Delivery-day exclusion (D25) is the adapter's alone.

## Golden vectors, sixth file (lesson bar v2)

`golden/lesson_series.json` holds one rate a session (`buildSessionRateSeries`), the counts behind `established`
(`evaluatePatternTiers`, from the counting code of `pattern_tiers.py`; contexts and observers are not modelled), and whole lesson-engine runs judged by ruling C.
Written by `apps/web/src/server/pilot/patterns/lessonSeriesGolden.test.ts` (`PPBF_WRITE_GOLDEN=1 npx jest
src/server/pilot/patterns/lessonSeriesGolden`). It also carries the approved bars, which the Python constants must match.

## Golden vectors for the lesson's baseline window

`golden/lesson_window.json` holds which sessions the app keeps in a lesson's baseline (`lessonTestedRange.ts`, and the whole
judging in `lessonJudgement.ts`): the 84 gym days back from the last session before the lesson. Written by
`apps/web/src/server/pilot/lessonWindowGolden.test.ts` (`PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/lessonWindowGolden`).
`tests/test_lesson_window_golden.py` holds `lesson_series.current` to it, and `repeat_sim/season.py` to the same cut on the
athletes it makes. Cases that turn on a clock are marked `"simulator": false`: the simulator has whole days only.

## Golden vectors for the pattern tiers (Track A of the replay)

`ppbf_sim/pattern_tiers.py` is the step from stored taps to emerging, pattern, established or none:
which readings count, which coach pairs are calibrated, and what each tier still needs
(`patterns/fromStore.ts`, `evidence.ts`, `episodes.ts`, `inference/reliability.ts`, `tiers.ts`), with
the review point of `knowledgeLadderWriter.ts`. `golden/pattern_tiers.json` holds the vectors, one
case to a line, and allows no tolerance. Regenerate, then run the Python tests:

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/patterns/patternTiersGolden
```

The module's docstring lists what is not copied and what a caller must give it. Two rules matter most:
fake ids are uuids, or zero-padded lower-case letters, digits and hyphens (any other id can change a
tier when two readings share an instant), and times are full ISO instants to the millisecond.

`readings_for_evaluation` in the same module is the read before it: which stored reports count at all
(`readBehaviourReadingsForEvaluation` in `behaviourObservations.ts`). `golden/report_read.json` holds two
made-up gyms' steps, answered by the real SQL on the disposable database:

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npm run test:migrations:behaviour-sample-windows
```

As for the daily windows, CI does not run that suite when only the twin or this file changes.

## Golden vectors for the ladder (Track A of the replay)

`ppbf_sim/ladder.py` is what the app saves of a standing and which saved standing counts
(`knowledgeLadderWriter.ts`, `knowledgeLadderReader.ts`). The database's own rule (D23) states the same
conditions; its suite is `knowledgeLadder.pg.test.ts`, and this file does not test it apart.
`golden/ladder.json` holds one made-up gym's steps in order. The real writer and reader produce it on
the disposable database, so regenerating it needs that suite:

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npm run test:migrations:knowledge-ladder-writer
```

As for the daily windows, CI does not run that suite when only the twin or this file changes.
Both switches are off in the app by default, and lesson rows are refused, so the twin has none.

## Golden vectors for the gap outcome (Track B of the replay)

`ppbf_sim/gap_outcome.py` is `assessGapOutcome` with the approved v2 bar behind it: which check-ins
stand before and after a delivery, and what ruling C may say about them. `read_load_waiting` in
`ppbf_sim/load_jumps.py` is `readLoadWaiting`. `golden/gap_outcome.json` holds the vectors, one case to
a line, and allows no tolerance. The ratification records in it are fixtures: nothing here ratifies a bar.

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/gapOutcomeGolden
```

Not copied: the gate that refuses anything but plain JSON data, the exact match of the bar's cited sources, and
the read before it. The caller leaves out check-ins after the review day; the module's docstring has the full list.

## Golden vectors for the recurrence model (item 8, run (e))

`golden/recurrence.json` holds vectors for `assessRecurrence` (`patterns/inference/recurrence.ts`: the Beta posterior
with a gym prior, its credible interval and the sequential test), the functions of `beta.ts` under it, and every refusal
of `assertPatternInferencePolicy` (`policy.ts`). Written by
`apps/web/src/server/pilot/patterns/inference/recurrenceGolden.test.ts` (`PPBF_WRITE_GOLDEN=1 npx jest
src/server/pilot/patterns/inference/recurrenceGolden`); twin: `recurrence.py`. On the golden cases numbers match within
1e-12, and the interval and `betaQuantile` within 1e-11, because the app finds them by bisection that stops at 1e-12;
one case with shapes of 190,000 has 1e-7. That is what was tested, not a general guarantee: a last bit in a log grows
with the size of the posterior, prior pseudo-counts and trials together. Use the twin up to about 1,000 of the two
together; `recurrence.py` says what happens beyond. The verdict counts a boundary as reached within `TIE_BAND` (1e-9,
times the boundary where that is above 1), in the app and in the twin, so an exact tie does not hang on the last bit of
a log. In the app only tests pass an inference policy today, so nothing live uses this model; whether it becomes a
library or is retired is open (OD-2026-12-20-004, D1). The conservative dual criterion, which the app does use, takes
the same band for its lines from `recurrence.ts`, so the band has to stay if the model goes.

## Golden vectors for the limits of the improvement options (item 21, slice 3a)

`ppbf_sim/improvement_limits.py` is `checkImprovementLimits` and `optionContactLevel` (`improvementLimits.ts`), with
`limitsStopReason` and the stage, limit and level lists behind them. `golden/improvement_limits.json` holds the vectors,
one case to a line, and allows no tolerance. Every limit, level and answer in it is made up. Research only: the app does
not call the copy, and the two agreeing on every case shows only that they agree there, not that the limits are right.

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementLimitsGolden
```

Inputs are what `JSON.parse` gives, so read the file with
`json.loads(text, object_hook=golden_compare.decode, parse_int=float)`: every number is a double, and `decode` turns
the markers NaN, Infinity and -0 are written as (`{"$nonFinite": "NaN"}`, `{"$minusZero": true}`) back into numbers.
A key left out is `js_compat.UNDEFINED`, not `None`, and the JavaScript rules the module needs (truthiness, `===`,
`trim`, `typeof`, `for ... of`) are in `js_compat`. The test compares the sign of every zero. An answer of
`{"jsError": "TypeError"}` means the TypeScript throws a TypeError there, as on `options` that are no list.

## Golden vectors for the episodes of the improvement options (item 21, slice 3a)

`ppbf_sim/improvement_episodes.py` is `buildEpisodes` (`improvementEpisodes.ts`): for each piece of work on a target,
whether it gives a usable episode, its readings before and after, and why not. `golden/improvement_episodes.json` holds
the vectors, one case to a line, and the test allows no tolerance. Every athlete, reading and rule value in it is made up.
Research only: the app does not call the copy, and the two agreeing on every case shows only that they agree there, not
that the rules are right.

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementEpisodesGolden
```

As for the limits: read the file with `json.loads(text, object_hook=golden_compare.decode, parse_int=float)`, and a
key left out is `js_compat.UNDEFINED`. A day is `YYYY-MM-DD` in the digits 0-9 with nothing after it, and a real day as
`Date` reads it (0000-01-01 is one; 2026-02-30 is not). A clock is `HH:MM:SS` the same way.

## Golden vectors for the comparison of the improvement options (item 21, slice 3a)

`ppbf_sim/improvement_comparison.py` is `compareOptions` (`improvementComparison.ts`): what each band names, if
anything, the answer for each option and episode, and why nothing is named. `golden/improvement_comparison.json` holds
the vectors, one case to a line. Every athlete, reading, value and arm in it is made up; none is approved. Research
only: the app does not call the copy, and the two agreeing on every case shows only that they agree there, not that the
comparison is right.

```sh
cd apps/web && PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementComparisonGolden
```

Read the file as for the limits. Answers, reasons, names, option keys and the order of every list must match exactly,
and numbers within the file's 1e-12. An option key is JavaScript's `JSON.stringify`: no spaces, numbers as JavaScript
prints them, and a lone surrogate escaped. Text is sorted by UTF-16 units, as `Array.prototype.sort` sorts it, so
U+1F94A comes before U+E000. A case that throws is held to its colon there, and whole, with the error's name, in
`golden/improvement_comparison_errors.json`, beside `tMultiple`'s own refusals.

The t multiple comes from `recurrence.beta_quantile`, whose bisection stops at 1e-12, with `log`, `exp` and `log1p` from
Python's own maths library. Where one rounds its last bit differently from Node's, t can move by up to about 5e-10 of
itself: at df 1 to 400, with confidences 0.001 to 0.995 in steps of 0.007 and seven usual ones, 6 of 60,000 values moved
more than 1e-12. No golden case does. Where t moves, an answer can move only when a bound lies within that change of t,
times the standard error, of the figure it is tested against: within about 5e-10 of the half-width. For example, at df 1
and confidence 0.5 t is exactly 1, and a change of -0.3 with a spread of 0.3 puts the top of its range at exactly 0: the
app works it out as -2.7e-13 and the copy as +2.7e-13. A difference's low is tested against 0 the same way, so the
option named, or the reason none is, can move while every answer stays the same: A twice, from [2, 3, 2, 3, 2] to [4, 5,
4, 5, 4] and to [3, 4, 3, 4, 3], and B once to [3, 4, 3, 4, 3], under the wider range and the pulled order with K0
0.8944271909967533, at df 1 and confidence 0.5, put A less B's low at +1.1e-16 in the app, which names A, and at
-9.3e-13 in the copy, which names nobody. Unlike recurrence's `TIE_BAND`, the comparison has no tie band at these
bounds, and is kept as it is (#3240, 8254917961). So answers and names are exact on every golden case, and on random
inputs given the same t, but not on every input.

## Known gaps

- The Python suite runs in CI's `static` job (`python -m pytest research/sim`); run it locally with any twin change.
- The twin reads `ratifiedAt` only as a full ECMAScript date-time
  (`YYYY-MM-DDTHH:MM:SS[.sss](Z|±HH:MM)`, offset at most ±23:59) naming a
  real calendar time.
  JavaScript's `Date.parse` accepts all of those and more (a date alone,
  `2026-02-30`, `24:00`, free text). So the twin refuses some dates the app
  accepts, and never accepts one the app refuses. `20260101` is refused by
  both (Python's own `fromisoformat` would read it). The baseline twin reads
  timestamps the same way.
- Baseline history with an unreadable `observedAt` is not vectored: JavaScript's
  sort with a NaN comparator is implementation-defined.
- `js_compat.js_number` reads plain decimal strings only; hex, `Infinity` and
  underscored strings differ from `Number()` and no vector uses them.
- A `d ** 2` instead of `d * d` in `baseline.py` is not caught by these vectors
  (it differs only in rare last-bit cases; the twin keeps `d * d`).

## Item 8a: generator, CPU benchmark, run (a)

`ppbf_sim/synth.py` makes seeded synthetic series (AR(1), trend, step effect, tied
whole-number scales); `ppbf_sim/gap_trigger.py` fires Rules 1 and 7 on them with the rules'
twins and builds D8's three baseline variants; `ppbf_sim/run_a.py` runs ruling C over the
grids with `multiprocessing`. The run is a command, never CI (the tests use tiny grids):

```sh
python -I research/sim/item8a.py benchmark --processes 1,6,12
python -I research/sim/item8a.py run-a --processes 12
python -I research/sim/item8a.py confirm --processes 12
python -I research/sim/item8a.py report
```

Each run command runs the parity suite first and refuses on a failure or uncommitted twins.
Seeds, the split and the outcomes were fixed before the run in
`results/item8a/PREREGISTRATION.md`; results and the report are beside it.

## Item 8b: candidate NAP floor and trend ceiling, with D8's baseline variants

`ppbf_sim/gap_trigger.py` gains a fourth baseline variant (`exclude_window_lag`), a trend, Rule 7's
weekly load-jump gate, records judged from their first point (D26) and an unselected series judged
at the same points (the gap without the selection); `ppbf_sim/run_b.py` judges each case once and
keeps the two numbers a NAP floor and a trend ceiling act on, so every candidate is scored exactly
without re-running (checked against the twin during every run); `ppbf_sim/report_8b.py` holds the
pre-registered selection rule and writes the tables. Commands (never CI):

```sh
python -I research/sim/item8b.py explore --part plain --processes 12   # then --part rtm, --part d26
python -I research/sim/item8b.py select
python -I research/sim/item8b.py confirm --processes 12   # once, after selection.json is committed
python -I research/sim/item8b.py report
```

Seeds, candidates and the decision rule were fixed before any run in
`results/item8b/PREREGISTRATION_8b.md`. Selected values are proposals; none is ratified here.

## Lesson bar v2: NAP floor and trend ceiling for behaviour lessons

`ppbf_sim/lesson_series.py` makes synthetic lessons as the engine reads them, `ppbf_sim/run_lesson.py` scores every
candidate at once, `ppbf_sim/report_lesson.py` is the selection rule and `lesson_bar.py` the command line (its header
lists the commands; never CI). The rule, cells and seeds were fixed before any run in
`results/lesson_bar_v2/PREREGISTRATION.md`. Selected values are proposals; none is approved here.

The study ran once, in December 2026. `lesson_bar_tables.py` builds `results/lesson_bar_v2/tables.md` from its files, and
`docs/current/SHADOW_LESSON_BAR_V2.md` says what they mean and which commits to re-run it from: the runner refuses once
`ppbf_sim/` has changed.

## Item 8c: the wellness flag and its variants

`ppbf_sim/day_series.py` makes check-ins on random days; `ppbf_sim/run_c.py` scores 45 settings of the wellness flag
at once (today's rule and 44 variants), compared with the twin on every row it reads; `ppbf_sim/report_8c.py` holds the
pre-registered rule, the check of a result file and the tables. Commands (never CI):

```sh
python -I research/sim/item8c.py benchmark --processes 1,6,12
python -I research/sim/item8c.py explore --processes 12
python -I research/sim/item8c.py select
python -I research/sim/item8c.py confirm --processes 12   # once, after exploration.json and selection.json are committed
python -I research/sim/item8c.py report
```

Seeds, cells and the rule were fixed before any run in `results/item8c/PREREGISTRATION.md`. A proposed variant is a
proposal; nothing is switched on here.

The registered run was made on 2026-12-28: nothing proposed. `results/item8c/FINDINGS.md` says what it shows.

## Item 8d: how often Rule 7 speaks, and ruling C on whole answers

`ppbf_sim/run_d.py` makes training loads and check-ins together and counts how often a coach sees Rule 7 (load up with
wellness down) and Rule 6; `ppbf_sim/report_8d.py` writes the tables. It describes today's rule and proposes nothing.

```sh
python -I research/sim/item8d.py benchmark --processes 1,6,12
python -I research/sim/item8d.py explore --processes 12
python -I research/sim/item8d.py confirm --processes 12   # once, after exploration.json is committed
python -I research/sim/item8d.py report
python -I research/sim/item8d.py ruling-c                 # no simulation: a table from item 8b's committed file
```

Seeds, cells and measures were fixed before any run in `results/item8d/PREREGISTRATION.md`.

The registered run was made on 2026-12-28: `results/item8d/FINDINGS.md` says what it shows.

## Item 8e: can a gym's own records tell K?

`ppbf_sim/run_e.py` makes gyms with a known K, the weight of the gym prior in the recurrence model ("Buhlmann k"), and
sees how well two estimators find it from the counts, and what a wrong K costs. `ppbf_sim/report_8e.py` holds the rule
that picks one and writes the tables.

```sh
python -I research/sim/item8e.py benchmark --processes 1,6,12
python -I research/sim/item8e.py explore --processes 12
python -I research/sim/item8e.py select                    # after exploration.json is committed
python -I research/sim/item8e.py confirm --processes 12   # once, after selection.json is committed too
python -I research/sim/item8e.py report
```

Seeds, cells, the rule and the policies it covers are in `results/item8e/PREREGISTRATION.md`, finalised before the full
exploration and the hold-out, after the pilot it discloses.

The registered run was made on 2026-12-28: `moments` was picked and confirmed. `results/item8e/FINDINGS.md` says what it shows.

**For items 8c, 8d and 8e:** each result pins a hash of the whole `ppbf_sim/` folder, `item8a.py`, the item's own
command file and its pre-registration (items 8d and 8e also `item8c.py`), and a later step refuses when one has
changed. So make a branch at the commit `explore` runs on, and commit the result files and run every later step there.

## Repeated lessons: can a second and a third lesson be credited?

`repeat_sim/` makes athletes whose coach gives lesson after lesson, and counts the labels each of five rules would give and how many
are false. Nothing here changes the app. Seeds, cells and the rule: `results/repeat_lesson/PREREGISTRATION.md`.

**Run in this order, from a clean checkout of main after this is merged.** Each command first runs the whole suite here, refuses on uncommitted code,
and never overwrites a file. Make a branch at that commit and stay on it: do not merge main into it, switch branch or edit code until
the last step is done. Run every step on the same PC. A command holds its result as an
`.unfinished` file while it runs. If one is left when no command is running:
- the result file is there too: if the command said the file exists, stop and report it; otherwise delete the `.unfinished` one;
- the command ended with an error from `os.link`: the `.unfinished` file is whole, so take `.unfinished` off its name by hand;
- anything else: the run was cut off, so delete it and give the command again.

At most two heavy commands at once. `benchmark` times only `explore`, on a sample of its cells that can miss the slowest
(about 60 to 90 athletes drawn for each one taught), so read its figure as a floor; it prints the most drawn in its sample beside the time. If it says a command would take more than
about 30 minutes, stop and say so before the run.

| step | command, after `python -I research/sim/repeat_lesson.py` | files it makes, in `results/repeat_lesson/` |
|---|---|---|
| 1 | `benchmark --processes 1,6,12` | none; copy what it prints |
| 2 | `switches --processes 12` | `switches.json` |
| 3 | `explore --option N --delay D --part P --processes 12` for D = 3, 8 and every part: option 0 has parts 1 and 2; options 1, 2 and 3 have parts 1 to 3; option 4 has parts 1 to 8 | 38 files `exploration_optionN_delayD_partP.json` |
| 4 | commit the 39 files, then `select` | `selection.json`; it prints the delay picked for each option, or none |
| 5 | commit it, then `confirm --option N --part P --processes 12` for each option picked and every part of it | `holdout_optionN_delayD_partP.json` |
| 6 | commit them, then `judge --option N` for each option picked | `confirmation_optionN.json` |
| 7 | `sensitivity --option N --processes 12` for N = 0 to 4 (again after a stop: it keeps finished files) | 5 files an option, 8 for option 4: `sensitivity_optionN_CHANGE.json` |

Steps 2 and 3 need no commit between them. Commit only files in `results/repeat_lesson/` during the run: a later step
refuses if the code or the pre-registration has changed. To try a command: `--tiny --out <a folder outside research/sim>` before it.

The study ran once, in December 2026, with `--processes 6`. `repeat_lesson_tables.py` checks its 89 files and builds
`results/repeat_lesson/tables.md` from them, and `docs/current/SHADOW_REPEAT_LESSON_DESIGN.md` says what they mean.

- `repeat_sim/rules.py`: the twins. `golden/lesson_repeat.json` (the lesson engine and the label step) and `golden/lesson_start.json` (the SQL
  behind SIA-23) hold them to the app; the file says which two parts have no app code to hold them.
- `repeat_sim/season.py`: one athlete and the coach. `repeat_sim/run.py`: the cells, the counts and the rule.

## The replay: a made-up gym, day by day

One command runs a made-up gym of 12 scripted athletes for 112 days through the twins of the app's
joined decision makers, as far as each step goes today: taps to pattern tier to ladder, and check-ins and load to suggestion to
what the energy check-ins did before and after the work. The lesson step is shown as held.

```sh
python -I research/sim/replay.py              # the full replay
python -I research/sim/replay.py --tiny       # a small check in a temporary folder
python -I research/sim/replay.py benchmark    # how long the full replay would take
```

It needs Python with `pytest`. It refuses if code here has uncommitted changes, then runs the parity suite. It writes `results/replay/`: `summary.md` (the page to read),
`trace.csv` (one row per athlete, step and day) and `summary.json`.

- `ppbf_sim/replay_gym.py` makes the records; `replay_run.py` replays them; `replay_report.py` writes the files.
- `ppbf_sim/replay_check.py` is a plain counter that calls no twin. It says whether the records
  allowed an answer that day, except where there is nothing to judge (the lesson step, no gap to follow, or a load card kept quiet by an open recovery gap).
  For the gap outcome it counts readings and does not check the verdict. An answer it does not support, or a silence it cannot explain, is an alarm.
- Scripts, expectations, seeds and design calls: `results/replay/PREREGISTRATION.md`, committed before the run.
- The registered run was made on 2026-12-27: `results/replay/FINDINGS.md` says which stories happened, and why one did not.
- From day 15 the replay **assumes** three approved bars are ratified: fault pattern, coach check and gap outcome. The lesson bar stays held. Every page says so.
