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
  vectors are chosen to hit branches and boundaries. None is a ratified number.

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
  can differ in the last bit, which flips a point that sits on a criterion
  line. Never add an epsilon to a comparison: that changes the algorithm.
- Sum with explicit left-to-right loops, never `sum()` (compensated in 3.12+).
- Treat whole floats (`3.0`) as integers, as JavaScript does.

## Known gaps

- The Python suite is not in CI yet; run it by hand with any twin change.
- The twin reads `ratifiedAt` only as a full ECMAScript date-time
  (`YYYY-MM-DDTHH:MM:SS[.sss](Z|±HH:MM)`, offset at most ±23:59) naming a
  real calendar time.
  JavaScript's `Date.parse` accepts all of those and more (a date alone,
  `2026-02-30`, `24:00`, free text). So the twin refuses some dates the app
  accepts, and never accepts one the app refuses. `20260101` is refused by
  both (Python's own `fromisoformat` would read it).

## Still to come (item 7, later slices)

Golden vectors and twins for `wellnessTrend`, `weeklySessionLoad.readLoadJumps`,
`formulas/baseline` with `engine` MVP-09, the body-mass flag and Rules 1-7 end
to end; then the synthetic generator, a CPU benchmark with the current rules as
the control, the simulation runs and a proposed versioned threshold set for
ratification.
