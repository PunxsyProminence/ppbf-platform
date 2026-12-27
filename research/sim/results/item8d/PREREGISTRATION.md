# Item 8d pre-registration: how often Rule 7 speaks (to be merged before any run)

Synthetic data only. This run measures and **proposes nothing**. The 2.0x load jump (OD-2026-10-04-012) and the
wellness fall (1.0 point, 2 check-ins, energy or soreness; OD-2026-10-04-015) are the owner's rulings and do not
change.

This is run (c) of the simulation plan, "Rule 7". Rule 7 speaks when training load jumped (Rule 6's test) and
check-in energy or soreness got worse. In the app a readiness drop can stand in for the second half; that part
is off here, see the assumptions. Run (d) of the plan needs no simulation: its table, `ruling_c_by_phase.md`,
comes from item 8b's committed file and is in this folder already.

**Seen before writing this:** item 8b's published files; how long this code takes; and one thing that follows
from the rules by arithmetic. A week counts when 0.75 of its sessions are rated (`RATED_SHARE_MIN`), and one
week in five that does not count keeps the load reader silent. No prompt rate from this generator has been
looked at.

| sessions a week | one rating missing | days load can be read, 10% missing | 25% missing |
|---|---|---|---|
| 3 | 2 of 3: the week does not count | 21% | 1.3% |
| 4 | 3 of 4: it counts, with a quarter of its load gone | 76% | 22% |

## Questions

1. How often does an athlete whose load and wellness never really changed get a Rule 7 prompt in 12 weeks?
2. When load really jumps and wellness does not, how often is the prompt Rule 7 by chance?
3. When both really happen, how soon does Rule 7 say so?
4. What do missing ratings do to this, at three and at four sessions a week?

## What is simulated

- **Wellness:** item 8c's generator (`day_series.py`), 3 check-ins a week on average, on random days, 1 point
  per latent SD.
- **Load:** three or four sessions a week, on the same weekdays every week. Load is RPE x minutes: RPE 5 and 30
  minutes, times one log-normal factor for the whole week, mean 1, drawn afresh each week. Minutes are whole and
  held to 1-300, the app's own limits.
- **Missing ratings:** each session goes unrated with the same chance. All sessions are attended and completed.
- **A real change** starts on the first watched day and lasts: load times 1.5, 2 or 2.5; energy and soreness
  both worse by 1.0 or 1.5 points before rounding; or both.
- **Reading, once a day** after 35 days of history, as in the app: records, `day_windows.py`'s rows, the
  readers' twins, then `derive_suggestions`. The scorer is compared with that twin on every athlete.
- Unchanged athletes are watched for 84 days, changed ones for 28.

## Cells

| factor | values |
|---|---|
| sessions a week | 3, 4 |
| spread of weekly load (coefficient of variation) | 0.15, 0.3, 0.5 |
| ratings missing | 0, 10%, 25% |
| phi of energy and soreness | 0, 0.3, 0.6 |
| load times | 1 (no change), 1.5, 2, 2.5 |
| wellness worse by | 0 (no change), 1.0, 1.5 points |

54 unchanged cells of 10,000 athletes; 594 changed cells of 2,000.

## Measures

Per cell, then averaged with every cell weighing the same:

- the share of athletes with a load prompt (Rule 6 or 7) and with Rule 7, within 12 weeks when unchanged and
  within 7, 14 and 28 days after a change. The rows for unchanged athletes stand beside the 7, 14 and 28 days,
  because prompts by chance are in every row;
- for unchanged athletes, the share with Rule 6, the share of days with Rule 7, with wellness down and with the
  load reader silent, and the share whose load is never read;
- for sensitivity only, load prompts and Rule 7 at ratios 1.5, 1.75 and 2.5 beside 2.0, with no ratings missing.

Three shares pool the athletes or days of their cells instead, because a cell can have none, and print how many they rest
on:

- of athletes with a load prompt within 28 days of a change, those whose first one is Rule 7;
- of unchanged athletes whose first load prompt is Rule 6, those who get Rule 7 later in the 12 weeks;
- of unchanged athletes' days on which load can be read, those with a load prompt. Missing ratings can silence
  the reader and also cause false jumps, and this shows the second apart from the first.

A result file is read only if it holds every cell of its run once and no other, with all its athletes and days.

**Hold-out, once.** `exploration.json` is committed first. The five unchanged cells where most athletes saw Rule 7 in 12 weeks are run again on the
hold-out seed. The worst of many cells looks worse than it is, so for those five the hold-out figure is the one
to quote. There is no pass or fail.

## Seeds

Each chunk of 250 athletes is seeded with the first 8 bytes, big-endian, of
`sha256("<master>|<split>|<cell key>|<chunk>")`, as in items 8a to 8c.

| split | master seed |
|---|---|
| `benchmark` (times only) | 2026122710 |
| `exploration` | 2026122711 |
| `holdout` | 2026122712 |
| `tiny-exploration`, `tiny-holdout` (trials) | 2026122713 |

## Design calls (AI calls under OD-2026-12-11-005 and OD-2026-12-20-003)

Each needs two AI reviewers to agree. Their answers are in the pull request that adds this file.

| call | picked | other options |
|---|---|---|
| load and wellness | drawn apart, so every Rule 7 prompt without a real change is chance | linked, since hard weeks do tire people; nobody has measured by how much |
| spread of load | one factor for the whole week, 0.15 to 0.5 | a factor per session, which partly cancels within a week |
| training days | three or four fixed weekdays, so every 7 days hold as many sessions; one missing rating silences the reader at three and not at four | random days, which would add to the spread and blur it; 2, or 5 or more, a week |
| missing ratings | each session by the same chance | whole weeks missing; athletes who never rate |
| shape of a change | starts at once and lasts | one hard week only; a slow climb |
| which wellness items get worse | both | one item, which item 8c covers |
| hold-out | the five worst unchanged cells, no pass or fail | none; every cell again |

## Assumptions to read the numbers by

- Spreads, missing shares, phi and check-in rate are choices, not readings of any gym's data. Recheck once real
  data exist. Phi is averaged away except in its own table.
- The spread holds for whole weeks. On four or five days of every seven the app's window mixes two weeks, and
  its spread is 0.7 to 0.8 of the stated one.
- A 2x jump sits exactly on the rule's line, so whether it is seen turns on that week's spread. A middling rate
  there is not a fault in the rule.
- Answers stop at 1 and 5, so changes of 1.0 and 1.5 points move the average answer by about 0.93 and 1.32.
- The four weeks before a lasting jump soon hold it too, so the ratio peaks at about day 7 and then falls.
- No gap is opened, so nothing silences a prompt. In the app, an open or recently closed gap does.
- Rule 1 and Rule 7's readiness half are off: no readiness method is established (`readinessProvenance.ts`).
- While the comparison waits on ratings the app shows a waiting card, under Rule 7's name when wellness is down
  (`suggestionBoard.ts`, `blockedLoadCards`). It is not simulated. Every silent day here comes from missing
  ratings, so nearly all of them would show one.
- Missing ratings can also cause a false jump, not only silence: at four sessions a week, some of the usual
  weeks' load is missing on 77% of the days that can be read at 10% missing, and on 97% at 25%. At three
  sessions this cannot happen. In the same way, a rating missing this week can hide a real jump.
- No rest marks are simulated, and no athlete trains other than three or four times a week.
- Bit-identical series on another operating system are not promised (`synth.py`).

## Changed since the approved plan (comment 8097215045 on issue 3013)

Before any run: the wellness change is fixed at 1.0 or 1.5 points on both items, and changed athletes are
watched for 28 days; the plan gave neither. Four sessions a week was added beside three. "Days until a true
'both' case is shown" became the shares at 7, 14 and 28 days.
