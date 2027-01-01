# Item 8d findings: how often Rule 7 speaks, and ruling C on whole answers

Synthetic data only. Line numbers without a folder are files in this folder. App lines are on `main` at `f3fb5546`.

## What was asked

Four questions (`PREREGISTRATION.md:22-27`): how often an unchanged athlete gets a Rule 7 prompt in 12 weeks; how
often the prompt is Rule 7 by chance when only load jumps; how soon Rule 7 speaks when both really change; and what
missing ratings do at three and four sessions a week. The run measures and proposes nothing
(`PREREGISTRATION.md:3-5`). A "load prompt" is Rule 6 or Rule 7 (`tables.md:5`).

## What the tables show

Unless it says otherwise, each figure is a mean over cells (over phi, and over load spread where it is not a column).
The hold-out figures are single cells, the missing-ratings table gives ranges across load spreads, and the ruling C
figures are a worst cell and a range across phi. "Came first" pools the athletes of its cells.

**Unchanged athletes, Rule 7 at least once in 12 weeks, no ratings missing** (`tables.md:11-13`, `:20-22`):

| spread of weekly load (CV) | 3 sessions a week | 4 sessions a week |
|---|---|---|
| 0.15 | 0.0% | 0.0% |
| 0.3 | 4.8% | 4.4% |
| 0.5 | 26.9% | 25.0% |

The five unchanged cells with most Rule 7 (all at CV 0.5, one of them with 10% of ratings
missing) were run again on fresh athletes: 26.9% to 30.2%
(`tables.md:131-135`). For those five the pre-registration says to quote these figures, not the first ones
(`PREREGISTRATION.md:77-79`).

**Load doubles, wellness does not** (no ratings missing): a load prompt came within 14 days for 60.3% (3 sessions)
and 60.7% (4), and Rule 7 for 22.0% and 21.1%. Of those with a load prompt within 28 days, Rule 7 came first for
18.5% and 18.4% (`tables.md:51`, `:87`).

**Load doubles, and energy and soreness both get worse by 1.0 point before rounding.** That moves the average answer
by about 0.93, just under the rule's 1.0 (`PREREGISTRATION.md:115`). No ratings missing (`tables.md:52`, `:88`):

| sessions a week | Rule 7 within 7 days | within 14 | within 28 |
|---|---|---|---|
| 3 | 34.6% | 47.6% | 53.0% |
| 4 | 34.2% | 47.6% | 53.2% |

For comparison, unchanged athletes got Rule 7 within 7, 14 and 28 days at 1.0%, 2.0% and 3.8% (3 sessions) and
1.1%, 2.0% and 3.7% (4) (`tables.md:45`, `:81`).

**Missing ratings** (unchanged athletes, `tables.md:14-19`, `:23-28`):

| sessions, ratings missing | days the load reader is silent | athletes whose load is never read |
|---|---|---|
| 3, 10% | 79.3-79.6% | 23.7-24.1% |
| 3, 25% | 98.6-98.7% | 87.2% |
| 4, 10% | 23.4-23.6% | 0.0% |
| 4, 25% | 78.1-78.2% | 9.5-9.6% |

Where missing ratings give fewer prompts (`tables.md:14-19`, `:23-28`), the reader is also reading less; that is not
a better rule. At four sessions a
missing rating can also cause a false jump (`PREREGISTRATION.md:122-124`).

**Ruling C** (`ruling_c_by_phase.md`, made from item 8b's committed file, no new simulation): at NAP floor 0.96 and
|Kendall tau| ceiling 0.9, with 5 readings before and 5 after, whole answers 1-5 and trend up to 0.05, the worst
false-effect cell is 2.95% (`:8-9`, `:20`). Those series were not picked by a trigger; on item 8b's Rule 7 cases the
worst was 3.73% (`:9-11`). At a step of 1 latent SD and no trend it finds the change in 5.8% to 14.3% of cases, by
phi (`:47`).

`tables.md` also has other load ratios, for sensitivity only (`tables.md:118-125`).

## What it means for the app's rules

Rule 7 is in `apps/web/src/server/pilot/progressionSuggestions.ts:430-510` and Rule 6 at `:336-396`
(OD-2026-10-04-015, OD-2026-10-04-012). The 2.0x jump and the 0.75 rated share are
`apps/web/src/server/pilot/weeklySessionLoad.ts:48` and `:62`. Ruling C is
`apps/web/src/server/pilot/patterns/inference/singleCase.ts:605`.

**Findings, in this simulation:**

- How often an unchanged athlete sees Rule 7 depends strongly on how much weekly load varies.
- Missing ratings leave the load reader silent for much of the time, most at three sessions a week.
- Ruling C at NAP floor 0.96 and |Kendall tau| ceiling 0.9 (whole answers 1-5, 5 before and 5 after;
  OD-2026-12-23-001, an AI call for Rule 7 energy gap outcomes only, in force only once an organization admin ratifies
  it) called a false effect in at most 2.95% of a cell on series not picked by a trigger (trend up to 0.05). On item
  8b's series picked by Rule 7's trigger the worst was 3.73%, and 3.58% on its hold-out
  (`ruling_c_by_phase.md:9-11`). With no trend it found a step of 1 latent SD in 5.8% to 14.3%, by phi (`:47`).

This file proposes no change. App Overwatch routes it.

## What it does not prove

- Nothing about any real athlete or gym. Spreads, missing shares, phi and check-in rate are choices
  (`PREREGISTRATION.md:109-110`).
- Load and wellness were drawn apart, so every Rule 7 prompt without a real change is chance here
  (`PREREGISTRATION.md:99`). Nobody has measured how they are linked.
- The stated load spread is for whole weeks. On four or five days of every seven the app's 7-day window mixes two
  weeks, and its spread is 0.7 to 0.8 of the stated one (`PREREGISTRATION.md:111-112`). Wellness was run only at
  3 check-ins a week and 1 point per SD (`PREREGISTRATION.md:31-32`).
- Gaps, rest marks, the readiness half of Rule 7 and the waiting card were not simulated
  (`PREREGISTRATION.md:117-121`, `:125`). In the app an open or recently closed gap silences a prompt.
- Only three or four sessions a week (`PREREGISTRATION.md:125`).
- A 2x jump sits exactly on the rule's line, so a middling rate there is not a fault in the rule
  (`PREREGISTRATION.md:113-114`).
- The hold-out covers five cells and has no pass or fail (`PREREGISTRATION.md:77-79`).
- The ruling C rows other than 5 and 5 on whole answers describe it and support no other use
  (`ruling_c_by_phase.md:3-5`).
