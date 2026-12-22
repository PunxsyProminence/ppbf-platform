# Item 8b report: trend, lag, gate and gapped-baseline runs; proposed v2 NAP floor and trend ceiling

Synthetic data only. Research, not policy. **Every value below is a PROPOSAL, not ratified.**
Under D2 (OD-2026-12-20-004) the NAP floor and baseline-trend ceiling come only from this
simulation and enter a v2 bar only after independent review and ratification, a later owner or
two-AI step; until then ruling C abstains. Numbers come from the JSON files in this folder;
`tables.md` is generated from them (`python -I research/sim/item8b.py report`). The plan,
candidates, decision rule and seeds were fixed beforehand in `PREREGISTRATION_8b.md`.

## Pins and order of events (UTC, 2026-12-22)

| step | commit | time | processes |
|---|---|---|---|
| `PREREGISTRATION_8b.md` committed with the code | `cd4d81177337dd9f664b6094c1c2610fdf840291` | 19:35:43, pushed 19:35:47 | - |
| first run started (`exploration_plain.json`, pins) | `cd4d8117` | 19:36:04 (717 s) | 12 |
| `exploration_rtm.json` | `cd4d8117` | 19:48:05 (1,376 s) | 12; set to Idle priority by Overwatch mid-run |
| `exploration_d26.json` | `cd4d8117` | 20:11:16 (194 s) | 10, Idle |
| `selection.json` committed and pushed | `2dc3115793a3b9a34886defb05b7adc6a20aeb58` | 20:14:58 | - |
| `holdout.json`, run once on holdout-8b 2026122203 | `2dc31157` | 20:15:14 (776 s) | 10, Idle |

- Parity suite before every run: 440 passed (430 from main plus 10 new 8b tests). Twins unchanged:
  `ppbf_sim/single_case.py` last commit `7f2af5318bf448d6a3aff7704df2ebda0ad82f21`, blob
  `cbcad7edc95e21cd930bfa270b4bc8993cad651c`; golden vectors unchanged.
- Machinery checks: all **432 of 432** plain cells shared with 8a reproduce 8a's tallies exactly
  (same seeds). Each case's NAP and |tau| were rebuilt bit for bit from the stored integers
  (checked on every case), and **345,850** cases were re-judged by the twin itself under four
  policies with no difference (one in 100; per file: 40,320, 200,768, 32,411, 72,351).
- At Overwatch's request (CPU at 100%) every run after the gap-trigger run used 10 processes at
  Idle priority. The chained D26 launch, which would have used 12, was stopped by the run guard
  (a temporary uncommitted line in `item8b.py`, reverted before the relaunch; HEAD unchanged).
  Results do not depend on the process count, because seeds are fixed per chunk (tested).

## Headline

1. **D8 can be resolved for the app-conforming scenario (Rule 7, energy on 1-5): `exclude_trigger`
   with NAP floor 0.94, confirmed on the hold-out.** Removing the rule's firing-side readings,
   and requiring NAP >= 0.94, keeps the false-"improved" rate at or below 5% in all 72 null
   conditions (gate always or intermittent, phi 0-0.6, trend 0-0.05, lag 0-6). Exploration:
   worst 4.47% (upper bound 4.89%). Hold-out: worst 4.66%, no cell above 5%, but that cell's upper
   bound is 5.09%: it sits at the nominal alpha, not below it.
2. **The cost is power.** A true 1 latent SD improvement is found 9.6% of the time (hold-out
   9.7%; 2.3-22.7% across conditions), a 0.5 SD one 3.9%. At OPEN the same variant finds 16.4%.
3. **8a's leading candidate, `exclude_window`, fails once a trend exists.** For Rule 7 at lag 0
   its baseline ends 15 readings before delivery, and a trend toward better of 0.05 SD per reading
   turns that gap into a false effect: 13.66% at phi 0, lag 0. Only floor 0.98 with ceiling 0.3
   or 0.2 rescues it (best: 0.3, power 7.1%). The new `exclude_window_lag` never holds (best
   11.14%).
4. **The plain-series values differ: floor 0.88, ceiling 0.2, confirmed.** They hold over all six
   phase lengths at trend <= 0.05, but mostly by abstaining. The 0.2 ceiling calls 36-73% of null
   series "baseline unstable" (mean 56%, against 13% at OPEN), and 1 SD power falls to 11.9%
   (OPEN 26.3%).
5. **Neither pair holds on the other's scope.** The gap pair fails 3 plain cells (worst 5.45%;
   hold-out 2, 5.03%). The plain pair fails the gap scope with every variant.
6. **None of these values carries to other scales or to a trend of 0.1.** The gap pair fails Rule
   7 on continuous and 1-10, and Rule 1 on continuous and 1-10 (5.49-7.75%). On plain series at
   trend 0.1, both pairs fail 22-24 of 72 cells (worst 7.8-7.9%).

## Proposals (nothing ratified)

| use | baseline variant | `minimumNonoverlap` (NAP floor) | `maximumBaselineTrend` (trend ceiling) | holds on | confirmed |
|---|---|---|---|---|---|
| gap outcomes, item 17 (Decision 1) | `exclude_trigger` | 0.94 | 0.9 | Rule 7 energy, 1-5, 5 v 5 | yes (worst 4.66%, upper 5.09%) |
| plain series, the lesson bar's use (Decision 2) | - | 0.88 | 0.2 | 5v5 to 10v10, trend <= 0.05 | yes (worst 4.31%) |

- At 5 baseline points a ceiling of 0.9 refuses only |tau| = 1, which OPEN also refuses: any
  ceiling from 0.9 up to OPEN gives identical verdicts there. The binding value of the gap pair is
  the floor, 0.94: at 5 v 5, at least 23.5 of 25 pairs improved.
- Per phase length (secondary, each confirmed): 5v5 0.94/0.4, 6v6 0.90/0.4, 8v8 0.92/0.4,
  10v10 0.86/0.2, 5v10 0.88/0.3 (hold-out upper bound 5.04%), 10v5 0.88/0.2.
- **Post hoc, not pre-registered, not a proposal:** if one bar must serve both uses, 20 pairs held
  on both exploration scopes (with `exclude_trigger` for gaps). The most powerful for gaps was
  0.94/0.4: gap power 8.1%, plain 10.6%. Its hold-out numbers are shown for information only
  (gap worst 4.11%, plain worst 4.39%) and are not a confirmation. A single bar would need its own
  pre-registered check on fresh seeds; holdout-8b is spent.

## D8: recommended baseline variant for item 17

**`exclude_trigger`**, under the gap pair above, for Rule 7's energy decline on the 1-5 scale.
The baseline is the last 5 energy readings before actual delivery, leaving out the readings on
the rule's firing side (the last 7 days at the firing, 3 readings at 3 a week). Readings between
the firing and delivery stay in. Fewer than 5 such readings means unassessed (D26). This is the
only variant that held with a usable floor, and it beat `include` (5.6%) and `exclude_window`
(7.1%) on power, the stated tie-breaker. It is a recommendation from this run, not an approved
rule; item 17's adapter still abstains until a v2 bar is ratified (D2). Limits:

- It holds only in the app-conforming scenario. Rule 1 (counterfactual) and other scales are not covered.
- Why it holds: the window's older side was selected for being HIGH (the rule fires on a fall
  from it), so the readings just before the firing side tend to be high. That pushes the false
  rate down (0.10-2.76% at lag 0, OPEN) and costs power. At lag 3, with autocorrelation 0.6 and
  a trend, the post-firing readings it keeps are still low, and the rate rises to 8.75% at OPEN;
  the 0.94 floor brings that cell to 4.21% (worst over the scope 4.47%).
- At lag 6 (5 or more readings between firing and delivery), `include`, `exclude_trigger` and
  `exclude_window` are the same baseline: all five readings come after the firing.

## What else the runs show (exploration, app-conforming, OPEN unless stated)

- **Selection and gap measured apart** (an unselected series judged at the same reading positions):
  - The gap carries most of `exclude_window`'s excess under a trend: unselected with its gap
    reaches 25.00% (lag 0, trend 0.05, phi 0.6) against 12.78% selected.
  - `include`'s excess is selection: 15.72% worst against 6.15% for the contiguous unselected series.
  - 8a's lag-0 closeness of `exclude_window` to the unselected rate was two effects partly
    cancelling, as Claude's 8a review suspected.
- **Trend**: `exclude_window` at lag 0, phi 0, goes 1.12% -> 3.81% -> 13.66% across trend 0,
  0.02 and 0.05 per reading. `include` goes 3.09% -> 5.43% -> 10.40%.
- **Intermittent load-jump gate** (open 1 week in 4): it raises `include`'s lag-0 rate, for
  example 10.02% -> 15.26% (trend 0.05, phi 0.6). Its effect on `exclude_trigger` is small
  (worst 8.58% against 8.75% at OPEN; under the pick both reach 4.47%).
- **D26, record from its first reading** (secondary): share left unassessed among fired athletes:
  - `exclude_trigger`: 17.5-40.8% at lag 0, none at lags 3 and 6.
  - `exclude_window`: 52-75% at lag 0, 44-67% at lag 3, none at lag 6.
  - `exclude_window_lag`: 52-75% at every lag.
  - `include`: none.

  Under the gap pair, `exclude_trigger` also holds in this run (worst 4.09% of judged; 1 SD found
  in 8.6% of fired athletes). `include` (7.87%) and `exclude_window` (8.85%) do not.
- **The two tests still disagree more than the reason code shows** (plain, OPEN): exactly one test
  finding an effect 796,371 times over all 864 cells, against 604,484 `SCD_TESTS_DISAGREE`. The
  largest gap is 4,734 against 2,647 of 10,000 (10 v 10, phi 0.6, trend 0.1, continuous, no effect).

## 8a wording, carried forward (not changed in 8a, so its reviewed head stayed its merged head)

- 8a's "worst cell 884 against 235 of 2,000" is the cell with the **largest gap** between the two
  counts, not the most cases where exactly one test found an effect.
- 8a's "removing the points the rule read takes out the selection" should read: removing them
  **removes the directly selected readings but does not necessarily eliminate selection bias**.
  8b shows both ways this happens: the readings left next to the removed ones carry the selection
  through autocorrelation, and in the opposite direction through the window's older side.

## Assumptions and limits

- Everything 8a assumed, plus:
  - the trend is linear, only toward better, at most 0.05 latent SD per reading in the decision
    scopes, and zero at the first monitored reading;
  - autocorrelation is at most 0.6;
  - the gate is weekly and independent of the measure, open 1.0 or 0.25 of weeks;
  - 3 readings a week;
  - the scale constants and points per SD are in `synth.py` (recheck once real check-ins exist);
  - Rule 1 is a counterfactual;
  - effects are latent steps before rounding.
- "Holds" at selection is strict (95% upper bound <= 5% in every null cell); confirmation is
  the point estimate <= 5% in every cell, as pre-registered. Two confirmed picks have a hold-out
  upper bound just above 5% (Decision 1: 5.09%; 5v10: 5.04%).
- holdout-8b is spent. Any new candidate, scale, rule or single combined bar needs new
  pre-registered seeds.
- Power is low everywhere. Under the proposals, a gap outcome will rarely say "improved" even when
  the intervention worked: about 1 in 10 at a 1 SD step. This is a property of 5 v 5 with ruling C,
  not of these values alone (OPEN finds 16-26%).
- `item8b.py` and the selection rule are research code. The shortcut `run_b.verdict_under`
  restates the twin's branch order for phases of at least 5 v 5 and is checked against the twin
  during every run. It is not a twin and must not be used by the app.

## Open points for Overwatch (not decided here)

1. Ratification route for the two proposed pairs, or a pre-registered check of one combined bar
   (post hoc candidate 0.94/0.4).
2. Whether Decision 2's ceiling 0.2 is acceptable when it abstains on about half of all plain
   series, or whether the lesson bar should be judged per phase (all six per-phase picks confirmed).
3. Whether a 1-in-10 detection rate is acceptable for gap outcomes. Longer phases do not
   obviously help once the values are tightened to hold: the plain per-phase picks find a 1 SD
   step 12.3-14.3% of the time from 5 v 5 to 10 v 10. Under D8 the gap judgment stays at 5 v 5.
4. Other measures and scales (any gap rule other than Rule 7 on 1-5) need their own run before
   these values are reused.
