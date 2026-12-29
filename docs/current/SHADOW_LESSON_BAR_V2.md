# SHADOW lesson bar v2: two proposed values, two decisions, one frozen set (design only)

**Status when written: PROPOSED, nothing approved, nothing in force, no app code changed.** Since then the set has been approved in code (OD-2026-12-27-006, an AI call, not the owner's words), and later items have built the checks in section 6 and the mapping in section 7. No organization admin has ratified it, so it is not in force. This is item 13 of the build order in `SHADOW_INTEGRATION_AUDIT_2026-12-24.md`, with the calls items 15 and 16 wait for. D2 (`OWNER_DECISIONS.md:943`) lets the lesson bar's NAP floor and baseline-trend ceiling come only from a simulation of the combined verdict, reviewed independently. The app's save now takes this set and no other lesson bar (#3013 comment 8122290124); nothing in the app reads a stored one yet.

Paths: `pilot/` is `apps/web/src/server/pilot/`; `results/` is `research/sim/results/lesson_bar_v2/`. Lines were read on main at `a8a908f9`. INFERRED and UNVERIFIED are marked. **All data is synthetic.**

## 1. The answer

| what | proposed | where it comes from |
|---|---|---|
| `minimumNonoverlap` (NAP floor) | **0.96** | simulation, confirmed on the hold-out |
| `maximumBaselineTrend` (ceiling on the baseline's Kendall tau) | **0.2** | simulation, confirmed on the hold-out |
| baseline: a condition, not a field | **every session in the 84 days up to the last one before the lesson** | the values were tested with this baseline only |
| `retentionWindowDays` | 1 | derived from the approved 24 hours |
| `minimumRetentionObservations` | 1 | derived from the approved labels |
| `minimumTransferContexts` | 1 | derived from P3 (OD-2026-12-27-006); a policy choice, no study gives a number |
| `acceptedMatchStates` | `['match']` | design choice, no source |
| `requireSameObserversAndTiming` (d1) | keep `true`, and build a check for it | simulation of a change of coach |
| match state (d2) | map the coach's ledger review | the tables and code in section 7 |

What the two values do, in the cells tested:

- **They rarely credit a lesson that did nothing.** The worst of 864 no-effect cells gave a false "effect" 4.46% of the time (95% upper bound 4.66%; the limit is 5%).
- **They miss most lessons that worked.** When a lesson really cut the fault share from its start level to 0.5, they said so 32.0% of the time at lags 5 and 8, the lags the rule compares. Over every lag it was 29.0%, and 1.1% in the hardest cell (`results/confirmation.json`). Those runs had no timing check. With it (section 6) some lessons that worked abstain too, so the real share is lower, most of all at 5 sessions a side (INFERRED; no run combines the two). "No effect detected" must never be shown as "the lesson did not work".
- **They often abstain.** 20.6% of no-effect baselines were called unstable.
- **They hold only in the range tested:** a lesson that starts within 8 sessions of the tier being first reached, judged once at 5 to 10 after points, at 2 coded sessions a week. A lower start level (0.85) took false effects to 7.0%, and a steeper trend (0.1) to 11.1%. Three sessions a week is borderline, so it is not supported (section 4).

## 2. What a lesson is judged on

- **One point is one session's fault rate**, occurrences over chances (`buildSessionRateSeries`, `pilot/patterns/inference/drift.ts:63`; used at `pilot/patterns/lessons.ts:679-680`). Improvement is down.
- **The athlete was picked for a high rate.** Only an `established` pattern counts (D23, `OWNER_DECISIONS.md:947`): share 0.9 or more, 7 sessions, 12 chances, 28 days, not two misses running (`pilot/learningPolicyApprovedV1.ts:51-58`). The rate can then fall with no help from the lesson.
- **An effect needs both tests** (ruling C, OD-2026-12-20-001): the conservative dual criterion, and Mann-Whitney with NAP.

That is why item 8b's plain-series pair, 0.88 / 0.2, was not reused. Its series had neither the rates nor the selection, and `OWNER_DECISIONS.md:835` says it is not ratified. On these lessons no candidate with a floor below 0.96 held. With the whole record as baseline, the worst false-effect rate was 11.7% for 0.88 / 0.2, and 5.9% for the energy-gap bar's 0.96 / 0.9.

## 3. The simulation

The rule was fixed first: `results/PREREGISTRATION.md` was merged in #3091 (`1e21829b`) before any run.

| step | commit | file |
|---|---|---|
| exploration, 4 lags | `e105c44` to `cb71def` | `results/exploration_lag*.json` |
| selection, before any hold-out run | `3968f94a` | `results/selection.json` |
| hold-out, run once | `321d8a6` to `8346fd6` | `results/holdout_lag*.json` |
| the pick judged on it | `3b3ad09f` | `results/confirmation.json` |
| sensitivity and its readings | `18e0057e`, `2ffd0d46`, `32f27e79` | `results/sensitivity_*.json` |

- **Cells:** 2 or 10 chances a session; start level 0.90 or 0.95; autocorrelation 0, 0.3, 0.6; trend 0, 0.02, 0.05 SD a session toward better; 0, 3, 5 or 8 sessions between the tier and the lesson (the lag); 5 to 10 after points. 40,000 lessons a no-effect cell, 5,000 a real-effect cell.
- **Candidates:** 10 floors (0.80 to 0.98), 8 ceilings (0.9 to 0.2) and 3 baselines, so 240.
- **Rule:** a candidate holds when every no-effect cell's upper bound, adjusted for the number of cells, is at or below 5%. The most powerful holder wins.

Every percentage in this section and the next is in `results/tables.md`, which `research/sim/lesson_bar_tables.py` builds from the result files.

| | exploration | hold-out |
|---|---|---|
| worst false-effect rate | 4.32% | 4.46% |
| its 95% upper bound | 4.52% | 4.66% |
| adjusted upper bound | 4.73% | 4.87% |
| power, lags 5 and 8 | 31.9% | 32.0% |
| no-effect baselines called unstable | 20.7% | 20.6% |

The pre-registered test on the hold-out was a 95% upper bound at or below 5% in every cell: **confirmed**. With no floor and no ceiling, the worst cell was 21.8% in exploration, so the approved v1 numbers are not enough alone.

The pick is the best of those tried. 0.2 was the lowest ceiling in the grid, so a lower one was never tested.

### The closest alternative

14 of the 240 held. Next in power are four almost equal ones, a floor of 0.98 with a ceiling from 0.6 to 0.9. The reviewers should look at them, because they cost far fewer abstentions. This table uses 0.98 / 0.6. The comparison was made after seeing the results. The first three rows are from exploration; the last two are mean power in the sensitivity runs (lags 0 and 5).

| whole record | 0.96 / 0.2 (picked) | 0.98 / 0.6 |
|---|---|---|
| worst false-effect rate | 4.32% | 3.34% |
| power, lags 5 and 8 | 31.9% | 29.4% |
| no-effect baselines called unstable | 20.7% | 2.4% |
| power if the share falls to 0.2 (sensitivity) | 57.3% | 66.2% |
| power if the share falls to 0.7 (sensitivity) | 10.3% | 9.2% |

- **For the pick:** it wins under the rule fixed beforehand, and it alone was tested on the hold-out.
- **For 0.98 / 0.6:** a wider margin under 5%, fewer abstentions, and more power on a large effect. Its highest false-effect rate was also lower in every sensitivity run with the same coach: 3.42% against 4.95% at 3 sessions a week, 6.06% against 6.96% at start level 0.85, 10.69% against 11.12% at trend 0.1. Counting any look it was 3.52% against 4.67%, and 4.44% against 6.38% at 3 a week. With the 60% coach it was higher (66.0% against 59.5%). Its hold-out numbers (worst 3.47%, power 29.4%) are for information only.
- **Recommendation: keep 0.96 / 0.2.** Changing it after seeing the results is what the rule was written to prevent. OD-2026-12-23-001 did choose a stricter value than its winner, but because that winner's upper bound passed 5%. This one's does not.

## 4. Limits of the two values

**A longer delay is a bigger risk.** On the hold-out, the worst false-effect rate climbed with the lag, and was highest at the longest one tested:

| sessions between the tier and the lesson | 0 | 3 | 5 | 8 |
|---|---|---|---|---|
| worst false-effect rate | 2.21% | 3.04% | 3.54% | 4.46% |

Eight sessions is about 4 weeks at 2 a week. The count starts when the tier was first reached, not when a lapsed pattern reached it again. A longer delay was not tested and could pass 5% (INFERRED from the climb). So a lesson that starts later than that must abstain, or get its own run first.

**Other changes.** Highest false-effect rate in each sensitivity run, one change at a time:

| change | highest rate | its 95% upper bound | cells above 5% |
|---|---|---|---|
| none | 3.50% | 3.69% | 0 of 192 |
| 5 chances a session | 1.95% | 2.09% | 0 of 96 |
| half the spread between sessions | 0.57% | 0.65% | 0 of 192 |
| 1 session a week | 3.72% | 3.91% | 0 of 192 |
| 3 sessions a week | 4.95% | **5.17%** | 0 of 192, but borderline |
| start level 0.85 | **6.96%** | 7.21% | 5 of 96 |
| trend 0.1 SD a session | **11.12%** | 11.43% | 14 of 96 |

- A true start level of 0.85 can still reach `established` by luck. Nothing in the app can see an athlete's true level, so this risk stays.
- **3 sessions a week is not supported.** Its upper bound fails the test the hold-out had to pass, and lag 8, where the main cells were worst, was not in that run.
- These runs cover lags 0 and 5 only. The worst decision cells were at lag 8, so a change could do more harm there than the table shows.

**Judge once.** Counting an effect at any look from 5 to 12 after points, the worst unchanged cell reached 4.67% (95% interval 4.47% to 4.88%). The pre-registered reading is "holds". This document still says to judge at one look, fixed beforehand, for two reasons: no lag-8 cell was in that run, and the same count reached 6.38% (6.15% to 6.63%) at 3 sessions a week.

**Where the power comes from.** Hold-out, every lag:

| | mean power |
|---|---|
| 2 chances a session | 14.4% |
| 10 chances a session | 43.5% |
| no trend | 19.8% |
| trend 0.05 | 39.0% |
| 5 after points | 32.9% |
| 10 after points | 26.4% |

- With no trend already helping, the bar finds only about one in five of the lessons that cut the fault share to 0.5.
- More chances a session help most, but they cost abstentions: at 10 chances 33.4% of no-effect baselines were called unstable, against 7.9% at 2. Waiting for more after points did not help.

**Ties weaken the ceiling.** The engine's trend measure keeps tied pairs in its denominator, which pulls it toward 0. At 2 chances a session the 0.2 ceiling refused 7.9% of no-effect baselines; a measure corrected for ties would have refused 40.6%. At 10 chances it was 32.6% against 45.5%. So with few chances a session the ceiling screens little. The false-effect rates above already include this.

**Not simulated:** contexts, observer calibration, the labels' repeated demonstrations and staggered starts, a worsening or curved trend, or more than 10 after points. The spread, levels, lags and sessions a week are choices, not readings of any gym. **Recheck once real reports exist**, and on any change to the `established` tier, the dual criterion or the engine's series.

My early benchmark (times only) ran without the parity check. Every run whose numbers appear here passed it first.

## 5. The four engine fields

The simulation does not set these. The reasoning is in section 3 of `SHADOW_LESSON_CONVERTER_DESIGN.md`, and nothing found since changes it.

| field | value | kind |
|---|---|---|
| `retentionWindowDays` | 1 | derived: `delayedProbe.minimumHours` 24, and the converter refuses any other value (`pilot/lessonPolicyConverter.ts:136-143`) |
| `minimumRetentionObservations` | 1 | derived: `likely_worked` and `worked_replicated` each require one delayed probe |
| `minimumTransferContexts` | 1 | derived from P3's default of 2 settings: the trained one plus one more (OD-2026-12-27-006). A policy choice; no study gives a number |
| `acceptedMatchStates` | `['match']` | design choice, the stricter one: a partly matched outcome never validates a lesson |

## 6. Decision d1: keep `requireSameObserversAndTiming`

**Call: keep it `true`, and feed a check.** The check the later item builds:
- **What it compares:** the readings that make up the two series (`pilot/patterns/lessons.ts:677-680`), taken before two readings of one attempt are merged, so both coaches of a double-coded attempt count.
- **The rule:** the set of coaches before the lesson must equal the set after it. If not, the lesson abstains.
- **A reading with no coach** (a machine's) cannot be shown to be the same observer, so a lesson with one in either series abstains.

| option | for | against |
|---|---|---|
| **A. Keep, with a check (chosen)** | the evidence below; it is in the approved bar (`pilot/learningPolicyApprovedV1.ts:69`); readings carry the coach (`pilot/patterns/types.ts:176`) | a later build, and many abstentions (below) |
| B. Drop it | nothing reads it today | removes an approved safeguard the evidence supports, and changes the bar's shape |
| C. Keep it unchecked | no work | the bar would claim something nobody checks (`SHADOW_LESSON_CONVERTER_DESIGN.md:35`) |

**Evidence.** A second coach records only part of the faults shown; the lesson does nothing:

| coach after the lesson records | highest false-effect rate | its 95% upper bound | cells pushed above 5% |
|---|---|---|---|
| every fault (same coach) | 3.50% | 3.69% | 0 of 192 |
| 80% of them | 22.26% | 22.68% | 90 of 192 |
| 60% of them | 59.55% | 60.03% | 139 of 192 |

The pre-registered reading is **keep**. It is decided on the 60% coach, who would just meet the approved calibration bar if half the chances showed the fault, and is a worst case. The 80% coach decides nothing but points the same way.

**The cost.** `established` needs at least two coaches with 3 sessions each (`pilot/learningPolicyApprovedV1.ts:57`). So a lesson abstains whenever only one of them records afterwards, and when a third coach recorded even one session in the 84 days and none after the lesson. In a gym where one coach follows each athlete, that could be most lessons (INFERRED; no data).

**Limits.**
- The runs compare one recording standard before with another after. They did not test mixed groups of coaches, so they support keeping the field, not this exact rule. A looser rule needs its own run first.
- The check misses the same coaches doing different shares of the sessions.
- "Timing" had no definition when this was written. It has one now, below.

**The same timing (TIMING-4).** App Overwatch's answer on #3013 (comment 8122053666, replacing part of 8121569981), an AI call two reviewers agreed on under OD-2026-12-20-003, recorded as OD-2026-12-27-005. It is built in `pilot/patterns/lessons.ts` (`seriesTimingBlockers`). "The same timing" means the same time of day:
- **What it compares:** every reading that makes up the two series, by the gym's clock time of its `observedAt`, to the second. Readings D25 leaves out, those of a session or an episode with readings on both sides of the lesson's start, are left out here too.
- **(a) Same half of the day:** all the readings, before and after, are before 12:00, or all are at or after it.
- **(b2) Medians:** the median clock time of the readings after the lesson falls within the clock times of those before it, from the earliest to the latest, both included, and the median of those before falls within those after. For an even count the median is the mean of the two middle times, not rounded.
- **If either fails,** the lesson abstains with `SERIES_TIMING_DIFFERS`. If a side has no reading, or a time cannot be read, it abstains with `SERIES_TIMING_UNDEFINED`.

**What informed it:** What Works Clearinghouse (2022), handbook 5.0, p. 108, Standard 4, as ChatGPT quoted it in 8121569981: "In terms of timing, the major concern is whether the data collection takes place at a different time of day between conditions". This lane could not open the handbook, so the wording and the page are UNVERIFIED here. How often an athlete is coded each week is not timing; that stays with section 9, point 3.

**How often it is wrong,** from App Overwatch's comment (two runs of 200,000 made-up lessons each, clock times uniform over a one-hour class). This lane's own run of the first table agrees to within 0.2 points:

| readings before / after | lessons with unchanged timing that abstain |
|---|---|
| 5 / 5 | 28.5% |
| 10 / 10 | 3.2% |
| 15 / 15 | 0.4% |
| 24 / 5 | 9.1% |
| 24 / 10 | 0.8% |

| real shift, 15 readings on each side | passes wrongly |
|---|---|
| start of class before, end of class after | 0% |
| minutes 0 to 40 before, 30 to 60 after | 0.06% to 0.08% |
| a shift that half overlaps | about 13%, the accepted limit (9% to 13% at other counts, OD-2026-12-27-005) |

**Limits of the timing rule:**
- It is INFERRED, an AI call listed for the owner's end-of-build review. It is a PPBF decision informed by that standard, not a test the standard prescribes.
- It shows that each side's median falls within the other's observed window. It does not show equal spreads of times, or equal conditions inside a session.
- A wide baseline can pass a narrow time after it only if its own median falls inside that narrow time.
- The rates above take every reading as its own draw over the hour, but a session's readings may sit close together. At the bar's minimum of 5 sessions a side, 15% to 22% of unchanged lessons abstain when each session's readings are bunched, against 3% or less when they are spread over the class (table below); with one reading a session it is the 28.5% above. App Overwatch accepted this as a limit in the safe direction (#3013 comment 8122290124).
- An attempt two coaches disagreed on adds nothing to either rate, but its clock times still count here.
- Classes that cross noon always abstain, which is the safe direction.

Share of unchanged lessons that abstain when a session has several readings (the relay's made-up runs, #3013 comment 8122128241, section 2):

| sessions before / after | 2 to 10 readings a session, inside one 10-minute block | 2 to 10 readings a session, spread over the class |
|---|---|---|
| 5 / 5 | 15% to 22% | 3% at 2 a session, under 0.1% at 4 or more |
| 24 / 5 | 4% to 6% | under 0.5% |
| 24 / 10 | 0.15% to 0.4% | at most 10 in 200,000 |

## 7. Decision d2: the match state comes from the coach's ledger review

**Call: map the ledger review.**

| option | for | against |
|---|---|---|
| **A. Map the review (chosen)** | the ladder's `outcome_id` already points at `intervention_outcome_reviews`, for that same intervention (`knowledge_ladder_migration.sql:36, :60-61, :295-297`); one active review for each execution (`intervention_evidence_migration.sql:106-109`); the engine already reads both answers (`pilot/patterns/lessons.ts:554-568`) | the mapping is new, and is ruled here |
| B. A decision's outcome | already uses the engine's four words; since #3072 both start screens send the `decision_id` that links it | it judges a decision's expected outcome, not this intervention; one decision can have several (`shadow_decision_loop_migration.sql:96-108`); the ladder's `outcome_id` cannot store it |

(The migration files are in `infra/azure/`, each with the prefix `pilot_slice_postgres_`.)

**The mapping.** The state is one word, so the first row that fits gives it:

| the coach's review | match state |
|---|---|
| hypothesis `confounded` | `confounded` |
| hypothesis `contradicted`, or performance `unchanged` or `declined` | `miss` |
| hypothesis `unresolved` or `insufficient_evidence`, or performance `unknown` | none |
| `supported` and `improved` | `match` |
| anything left | `partial` |

**The blockers are not first match.** Both raw answers go to the engine beside the state, and it raises every blocker they earn. A review left `unresolved` of a performance that `declined` raises `OUTCOME_UNRESOLVED` and `OUTCOME_MISS`. A test in `pilot/patterns/lessonSeriesGolden.test.ts` holds the engine to that, whether the state it is given is `miss` or `match`.

**"None" needs a small engine change.** `InterventionMatchState` has no such value (`pilot/patterns/types.ts:535`). It must accept null, under two rules:
- **Null adds no blocker only when the raw answers raise `OUTCOME_UNRESOLVED`. Otherwise null blocks by itself.** The raw answers are optional in the engine's type, so a null state with no answers would otherwise pass unreviewed. The next item needs a test for that input.
- **A null state is not a missing review.** The result's `outcomeMatchState` is already null when there is no review at all, so a screen must read the blockers to tell the two apart.

**Built since** (lane ALGO-LESSON-BAR-IN-FORCE): `matchStateFromReview` and `lessonOutcomeFromReview` in `pilot/lessonPolicyConverter.ts`; the null state in `pilot/patterns/lessons.ts` (`LessonOutcomeReview`, not `types.ts`), where null always raises `OUTCOME_UNRESOLVED`, so a null state with no answers blocks too. `readLessonLedgerInputs` returns the mapped outcome. `pilot/lessonEvaluator.ts` calls it; nothing in the app calls that yet.

All 30 combinations, with the blockers the engine returned when I ran each one (for "none" I passed `match`, which adds no blocker):

| hypothesis | performance | match state | outcome blockers | |
|---|---|---|---|---|
| `supported` | `improved` | `match` | none |  |
| `supported` | `unchanged` | `miss` | `OUTCOME_MISS` | the table refuses it |
| `supported` | `declined` | `miss` | `OUTCOME_MISS` | the table refuses it |
| `supported` | `mixed` | `partial` | `OUTCOME_MISS` |  |
| `supported` | `unknown` | none | `OUTCOME_UNRESOLVED` |  |
| `partially_supported` | `improved` | `partial` | `OUTCOME_MISS` |  |
| `partially_supported` | `unchanged` | `miss` | `OUTCOME_MISS` | the table refuses it |
| `partially_supported` | `declined` | `miss` | `OUTCOME_MISS` | the table refuses it |
| `partially_supported` | `mixed` | `partial` | `OUTCOME_MISS` |  |
| `partially_supported` | `unknown` | none | `OUTCOME_UNRESOLVED` |  |
| `contradicted` | `improved` | `miss` | `OUTCOME_MISS` |  |
| `contradicted` | `unchanged` | `miss` | `OUTCOME_MISS` |  |
| `contradicted` | `declined` | `miss` | `OUTCOME_MISS` |  |
| `contradicted` | `mixed` | `miss` | `OUTCOME_MISS` |  |
| `contradicted` | `unknown` | `miss` | `OUTCOME_MISS`, `OUTCOME_UNRESOLVED` |  |
| `unresolved` | `improved` | none | `OUTCOME_UNRESOLVED` |  |
| `unresolved` | `unchanged` | `miss` | `OUTCOME_MISS`, `OUTCOME_UNRESOLVED` |  |
| `unresolved` | `declined` | `miss` | `OUTCOME_MISS`, `OUTCOME_UNRESOLVED` |  |
| `unresolved` | `mixed` | none | `OUTCOME_UNRESOLVED` |  |
| `unresolved` | `unknown` | none | `OUTCOME_UNRESOLVED` |  |
| `confounded` | `improved` | `confounded` | `OUTCOME_CONFOUNDED` |  |
| `confounded` | `unchanged` | `confounded` | `OUTCOME_CONFOUNDED`, `OUTCOME_MISS` |  |
| `confounded` | `declined` | `confounded` | `OUTCOME_CONFOUNDED`, `OUTCOME_MISS` |  |
| `confounded` | `mixed` | `confounded` | `OUTCOME_CONFOUNDED` |  |
| `confounded` | `unknown` | `confounded` | `OUTCOME_CONFOUNDED`, `OUTCOME_UNRESOLVED` |  |
| `insufficient_evidence` | `improved` | none | `OUTCOME_UNRESOLVED` |  |
| `insufficient_evidence` | `unchanged` | `miss` | `OUTCOME_MISS`, `OUTCOME_UNRESOLVED` |  |
| `insufficient_evidence` | `declined` | `miss` | `OUTCOME_MISS`, `OUTCOME_UNRESOLVED` |  |
| `insufficient_evidence` | `mixed` | none | `OUTCOME_UNRESOLVED` |  |
| `insufficient_evidence` | `unknown` | none | `OUTCOME_UNRESOLVED` |  |

The table's own check refuses the four marked rows (`intervention_evidence_migration.sql:95-97`). Only `supported` with `improved` passes. `partial` blocks as `OUTCOME_MISS` because only `match` is accepted, and adds the `COUNTEREVIDENCE_PRESENT` warning.

## 8. The exact set the code would add

One entry in `APPROVED_LESSON_POLICY_SETS` (`pilot/lessonPolicyConverter.ts:71`), in the shape of `ApprovedLessonPolicySet` (`:58-61`). The bar is the approved v1 bar, unchanged. **This document does not add it.** Built since, in `pilot/lessonPolicyApprovedV2.ts`, after OD-2026-12-27-006. Nothing is in force until an organization admin ratifies it.

Where each field comes from, as that entry records it: `minimumTransferContexts` 1 is derived from P3's default of 2 settings (the trained one plus one more), a policy choice made by that call and not an explicit 2026-10-18 approval of this field; `retentionWindowDays` and `minimumRetentionObservations` come from the v1 bar; `['match']` is the strictest choice; 0.96 and 0.2 are the pre-registered selection, confirmed once on the hold-out.

```ts
{
  bar: APPROVED_ATHLETE_LESSON_V1,
  engineFields: {
    minimumTransferContexts: 1,
    retentionWindowDays: 1,
    minimumRetentionObservations: 1,
    acceptedMatchStates: ['match'],
    minimumNonoverlap: 0.96,
    maximumBaselineTrend: 0.2,
  },
}
```

I ran this set through `convertLessonBarWith` in a throwaway test: it converts when listed, and is refused with `ENGINE_FIELDS_NOT_APPROVED` when not.

## 9. What later items must build before these values may judge a lesson

1. **The baseline.** Hand the engine every session in the 84 days counted back from the last session before the lesson, and no older one. `pilot/patterns/lessons.ts` applies no window itself. The values were not tested with any other baseline.
2. **One look, fixed beforehand, at 5 to 10 after points.** A lesson is judged once, not after every session. Nothing is claimed past 10. Which look is not decided here.
3. **The range tested.** A lesson that starts more than 8 sessions after the tier was first reached abstains until a run covers it. So does an athlete coded 3 or more times a week.
4. **The coach and timing check** (section 6).
5. **The mapping and the null state** (section 7).
6. **The words on screen.** An abstention or "no effect detected" must not read as "the lesson failed".

**Built since, points 1 to 3:** `pilot/lessonTestedRange.ts`, which `pilot/lessonJudgement.ts` asks for `pilot/lessonEvaluator.ts`; nothing in the app calls that yet. What this section left open is answered below, by App Overwatch's comments 8149460254 and 8150185239 (issue 3005) except the first row. They are AI calls, to be listed for the owner's end-of-build review:

| open here | answer |
|---|---|
| is the 84th day in | yes: a session exactly 84 gym days before the last one is in the baseline, as it was in the runs (`current` in `research/sim/ppbf_sim/lesson_series.py`) |
| which look | the end of the first gym day by which 5 session points after the lesson count, on that day's own verdicts. A later change in who counts does not move it. More than 10 by then abstains |
| "3 or more times a week" | 3 or more sessions with any coded reading, counting or not, in any 7 gym days in a row, from the baseline's start to the look |
| "first reached" | the earlier of what today's record gives, asked at each gym day's end and, on a day with several sessions, at the end of each; and the day the first saved `established` snapshot was evidence for. The session that reached it is not counted: 8 after it pass, 9 abstain. Known only by the day, one session that ended that day is taken as the one, and any with a reading on a later day is after it. A first reach that cannot be shown abstains |
| the shortest baseline | 9 session points, the fewest in the runs the values were chosen and confirmed on. Fewer came up only in the sensitivity run at one session a week |

The cost of the weekly rule: one extra session in one week turns a lesson away.

**A limit of the first reach.** The tier is asked for only at the end of a session or of a day. If a coach pair became calibrated through another athlete's session, the tier may have been reached before this athlete's next session that day began. That session is then taken as the one that reached it, so the count is one short; and if it lost the tier again, that reach is not seen at all. On a day with one session only the day's end is asked, so a tier reached at that session's end and lost by the day's end, through another athlete's session, is not seen either.

OD-2026-12-27-006 adds more for the evaluator to build: calibration in the lesson path, a check that the athlete improved in the trained setting before transfer counts, and abstention for "better = up" lessons and for baselines shorter than any tested.

Adding the set, ratifying it in the app and lifting the holds stay separate steps (audit items 13, 17, 18 and 19).

## 10. Reviews, sources and how to re-run

**Reviews.** The code and the pre-registration were reviewed before any run by two Claude reviewers with fresh context, then by App Overwatch's Claude reviewer and ChatGPT (#3091, comments 8107106338 and 8107190649, both SHIP). The same two fresh-context reviewers then recomputed the results from the raw tallies, redrew five full cells to identical counts, and checked the citations and both decisions; after fixes both said SHIP. App Overwatch's and ChatGPT's reviews are on the pull request that adds this document (#3103). The calls are not final until those reviewers agree.

**Published sources: none opened by me, so nothing here rests on them, except that the timing rule in section 6 was informed by one, as quoted to this lane.** This container's network refuses `ies.ed.gov` and `pmc.ncbi.nlm.nih.gov`. What each says about phase length, baseline trend, NAP, timing or a change of observers is UNVERIFIED here:
- What Works Clearinghouse (2022), Procedures and Standards Handbook 5.0, chapter VI
- Kratochwill et al. (2010), Single-case designs technical documentation
- Fisher, Kelley and Lomas (2003), JABA 36(3), 387-406
- Parker and Vannest (2009), Behavior Therapy 40(4), doi:10.1016/j.beth.2008.10.006

**Re-running.** The runner refuses if its code changed after the selection, and main has since added files to `research/sim/ppbf_sim/`. So use the study's own commits. A squash merge leaves the later two off main, so first run `git fetch origin pull/3103/head`:
- **Exploration and selection:** check out `1e21829b` and run `explore` at each lag, then `select`.
- **Hold-out:** check out `3968f94a` and run `confirm` at each lag, then `judge`.
- **Sensitivity:** check out `3b3ad09f` and run `sensitivity`, then `read`.
- **Compare** the `results` part of each file. The header holds the time and machine. Identical numbers on another operating system are not promised.

## 11. Where this is recorded

In `OWNER_DECISIONS.md`, which is the source where it and this document differ: OD-2026-12-27-006 (the set) and OD-2026-12-27-005 (the timing). The draft text this section held is replaced by those entries.

Neither entry states these two calls, so they stand on sections 6 and 7 alone:
- **d1's other half:** the same set of coaches must have recorded before and after the lesson, or it abstains.
- **d2:** the match state is mapped from the coach's active ledger review, and every blocker the review earns is raised.
