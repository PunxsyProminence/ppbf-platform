# SHADOW lesson converter: how the approved lesson bar drives the lesson engine (design only)

**Status: DESIGN, since built in `apps/web/src/server/pilot/lessonPolicyConverter.ts`; no number ratified. The six fields' values are since approved in code (OD-2026-12-27-006, an AI call) and not in force. Where the two differ, the code is stricter and says so in its header.** Build item 12 of the SHADOW algorithm queue (OD-2026-12-20-004, calls D4(b) and D26's converter). It proposes how a ratified lesson bar becomes the policies the engine reads, and proposes values, each with its source or an honest "no source", for the four engine fields no approved number covers. Under D2, verdict test C (`assessRulingC`) abstains until a v2 policy is approved and ratified, and ratification goes through the authenticated organization-admin route; this document performs neither. An AI call under OD-2026-12-20-003, to be checked by both review lanes and listed for Jason's end-of-build review.

Claim labels: OBSERVED (read in the file at origin/main `8d17c86a`, 2026-12-21), REPORTED (from a document I read but did not re-derive), INFERRED, UNVERIFIED.

## 1. What exists today (OBSERVED)

- **The approved v1 bar** is `APPROVED_ATHLETE_LESSON_V1` (`apps/web/src/server/pilot/learningPolicyApprovedV1.ts`, Jason 2026-10-18, relayed): 5 baseline points, 5 after points, effect rule `conservative_dual_criterion` with shift 0.25 SD, alpha 0.05, 3 immediacy points; baseline-trend screen 0.85; delivery must be recorded; same observers and timing; a delayed probe at least 24 hours after and within 7 days; three labels (`improved_after`, `likely_worked`, `worked_replicated`) with demonstration counts; follow-ups at weeks 1, 4 and 12; regression after 3 consecutive; recheck after 14 days absent. Its own header: "NOTHING HERE IS IN FORCE". A gym admin ratifies it through `/api/pilot/admin/learning-policies`; until then evaluators read no bar and abstain.
- **The bar's type** is `AthleteLessonBar` (`learningPolicies.ts:68-85`, validated at `:239-245`). Outside that validator and the admin screen's display (`app/admin/learning-policies/page.tsx:78-79`), nothing on main reads `delayedProbe`, `followUpWeeks`, `labels`, `requireSameObserversAndTiming` or `requireDeliveryRecorded` (a search of `apps/web/src` and `apps/web/app`, 2026-12-21; not a proof that no other repo path does).
- **The lesson engine** `evaluateValidatedAthleteLesson` (`patterns/lessons.ts:359`) reads an `AthleteLessonPolicy` (`:56-81`): `minimumTransferContexts`, `retentionWindowDays`, `minimumRetentionObservations`, `acceptedMatchStates`, plus `policyVersion`, `ratifiedByAccountId`, `ratifiedAt` and the literal `requireHumanReviewedOutcome: true`. `assertAthleteLessonPolicy` (`:83-126`) accepts any whole number of at least 1 for the two counts, any positive number of days, and refuses `confounded` and `miss` in the accepted states. **Those four fields are the "four engine fields with no approved number"** (my reading of D4(b); the lane's own reconciliation file was not available to me, so say so if it meant others).
- **The verdict policy** for test C is two objects in `patterns/inference/singleCase.ts`: `SingleCaseDesignPolicy` (`minimumBaselineObservations`, `minimumTreatmentObservations`, `minimumNonoverlap`, `maximumBaselineTrend`, `significanceLevel`, plus the three ratification fields) and `DualCriterionRule` (`baselinePoints`, `afterPoints`, `shiftSd`, `alpha`, `immediacyFirstPoints`, `baselineTrendScreenMaxNap`).
- **The delivery blocker** is applied in the engine unconditionally: any adherence other than `not_delivered` that is not one of `delivered_as_planned`, `delivered_with_deviations`, `under_delivered` blocks with `INTERVENTION_DELIVERY_UNRECORDED` (`lessons.ts:~505-521`; the blocker is pushed at `:520`). The comment there says the distinction between "delivered as planned" and the other two "is the policy converter's to keep".

## 2. The converter

One pure function, `convertLessonBar(ratified) -> { verdictPolicy, dualCriterionRule, lessonPolicy } | abstain`, in a new file beside `learningPolicies.ts`. It takes a ratified `AthleteLessonBar` row (with who ratified it and when) and returns the three objects the engine and test C read.

- **No ratified v2 bar, or a row that fails `assertApprovedBar`: return abstain**, so callers abstain as they do today. The converter never fills a field from a default.
- `policyVersion`, `ratifiedByAccountId` and `ratifiedAt` are copied from the ratified row, never invented.
- Every number below comes from a ratified bar field or is absent; the converter holds no number of its own.

| Target | Source in the bar | Status |
| --- | --- | --- |
| `dualCriterionRule.baselinePoints`, `.afterPoints`, `.shiftSd`, `.alpha`, `.immediacyFirstPoints` | `baselinePoints`, `afterPoints`, `effectRule.shiftSd`, `.alpha`, `.immediacyFirstPoints` | approved v1 values 5, 5, 0.25, 0.05, 3 |
| `dualCriterionRule.baselineTrendScreenMaxNap` | `baselineTrendScreenMaxNap` | approved v1 value 0.85 |
| `verdictPolicy.minimumBaselineObservations`, `.minimumTreatmentObservations`, `.significanceLevel` | `baselinePoints`, `afterPoints`, `effectRule.alpha` | D2: reuse 5, 5, 0.05 |
| `verdictPolicy.minimumNonoverlap`, `.maximumBaselineTrend` | none | **no approved number.** D2: only from a simulation of the combined verdict (ties, autocorrelation, unequal phases, baseline trend; 5- and 6-or-more-point phases), reviewed independently, in a v2 bar. Not proposed here. |
| `lessonPolicy.retentionWindowDays` | `delayedProbe.minimumHours / 24` (only when a whole multiple of 24; else abstain) | see 3a |
| `lessonPolicy.minimumRetentionObservations` | `labels.likely_worked.delayedProbe` | see 3b. Built: a stated count is refused when that flag is false (`RETENTION_COUNT_DISAGREES_WITH_DELAYED_PROBE`) |
| `lessonPolicy.minimumTransferContexts` | none | see 3c |
| `lessonPolicy.acceptedMatchStates` | none | see 3d |
| delivery | `requireDeliveryRecorded` | the engine already requires it always; the converter keeps the three adherence words apart (section 4) |
| labels, follow-ups, regression, recheck | `labels`, `followUpWeeks`, `regressionAfterConsecutive`, `regressionWhenEffectRuleFails`, `recheckAfterAbsenceDays` | not engine inputs; handed on unchanged as `labelRules` to the step that names `improved_after`, `likely_worked`, `worked_replicated` (section 8) |
| `requireSameObserversAndTiming` | the flag | Built, on decision d1 (`SHADOW_LESSON_BAR_V2.md` section 6): whenever the engine compares before with after it checks that the same coaches recorded both, and the converter refuses a bar that waives it. It also checks that both were recorded at the same time of day (TIMING-4, same section), and abstains if not (`SERIES_TIMING_DIFFERS`) or if that cannot be compared (`SERIES_TIMING_UNDEFINED`) |

D4(a): suggestion outcomes share test C but not the behaviour-specific transfer and retention fields. As built, this converter serves the behaviour-lesson path only; suggestion (gap) outcomes get their own approved, separately scoped verdict policy from `gapOutcomeVerdictPolicy.ts` (OD-2026-12-23-001), and neither path supplies the other's values.

## 3. The four fields: proposed values for a v2 bar (none ratified)

Since approved as part of the v2 set (OD-2026-12-27-006), with the values proposed here. That entry derives 3c's 1 from P3, not from the engine's floor.

### 3a. `retentionWindowDays`: propose 1 (derived, not new)

The approved bar already says a delayed probe comes at least 24 hours after (`delayedProbe.minimumHours: 24`), and the engine measures retention from the lesson's end (`retentionFromMs`, `lessons.ts:287`). 24 hours is 1 day, so the converter sets `retentionWindowDays = minimumHours / 24` when `minimumHours` is a whole multiple of 24, and abstains otherwise. The bar's validator accepts any whole number of hours (at least 1) but the engine's field is days; a 36-hour bar would give 1.5, and rounding either way would change what Jason approved (review lane B). This adds no number.

- **Source for the number:** none. The local research report (`Documents\PPBF-overwatch\research\HABIT-AND-LESSON-THRESHOLDS-2026-10-18.md`, row C1, REPORTED) rates it "B for direction, D for numbers": 24 hours is a convention separating immediate from delayed performance; it is not a measured threshold.
- **Source for the direction:** Kantak, S. S., & Winstein, C. J. (2012). Learning-performance distinction and memory processes for motor skills: a focused review and perspective. *Behavioural Brain Research, 228*(1), 219-231. Existence and abstract checked 2026-12-21 ([PubMed 22142953](https://pubmed.ncbi.nlm.nih.gov/22142953/)): performance at a delayed retention or transfer test is a better indicator of motor learning than performance at the end of practice. Full text not read.
- **Gap the converter cannot close:** the engine's window is a lower bound only (`observedMs - fromMs >= windowMs`, up to `asOf`). The bar's upper bound ("within 7 days") and the 1, 4 and 12 week follow-ups are not expressible in this field. They belong to the follow-up lifecycle, not here. So a retention observation months after the lesson counts as retention, and the field cannot express "within 7 days"; that is intentional until a v2 bar says otherwise (lane A's review).

### 3b. `minimumRetentionObservations`: propose 1 (derived, not new)

`labels.likely_worked` and `labels.worked_replicated` both require `delayedProbe: true`, one delayed probe. The engine counts improvement observations at least the window after the lesson, so the smallest count that makes the approved labels' condition checkable is 1. The converter reads it from `labels.likely_worked.delayedProbe` (true gives 1; a v2 bar that wants more states a number).

- **Source for the number:** none. The report finds no published numeric standard for retention checks of boxing technique (its search log, "Not found (c)", REPORTED). Do not present 1 as evidence-based; it is the floor the approved wording implies.

### 3c. `minimumTransferContexts`: no sourced value; propose the engine's own floor of 1 and say so

The bar has no transfer item. The report rates the transfer part of row P1 "C" and finds no numeric standard for transfer in coaching of boxing (REPORTED). Stokes, T. F., & Baer, D. M. (1977), *An implicit technology of generalization*, *Journal of Applied Behavior Analysis, 10*(2), 349-367, doi:10.1901/jaba.1977.10-349 (PMID 16795561, PMC1311194; abstract only, ids REPORTED by review lane B) organises studies that assess or program generalization under nine headings, one of them "Train Sufficient Exemplars"; the abstract gives no number of contexts.

- **Proposal:** 1, the value the code's own refusal message justifies ("improvement only where it was trained is not transfer"), until a simulation or the owner sets more. A higher count is a policy choice with no source today; I propose none.
- **Why it matters:** the engine already blocks with `NO_TRANSFER_EVIDENCE` at zero contexts and `TRANSFER_CONTEXT_NOT_DISTINCT` below the count (`lessons.ts:569-572`), so 1 is the weakest bar that still requires improvement outside the trained context.

### 3d. `acceptedMatchStates`: propose `['match']` (a design choice, no number)

The states are `match`, `partial`, `miss`, `confounded` (`patterns/types.ts:535`). The engine already refuses `confounded` and `miss`. `partial` would pass the gate with a `COUNTEREVIDENCE_PRESENT` warning (`lessons.ts:536-538`). The approved bar says nothing about it. Proposal: accept only `match`, so a human-reviewed outcome that only partly matched never validates a lesson; a coach still sees it, as a partial outcome, and the lesson stays at whatever label the evidence supports. Alternative: `['match', 'partial']` with the warning, if the owner prefers fewer abstentions. **No source applies**; this is a safety-side default, and the reviewers should treat it as such.

## 4. Delivery words (the converter's own job)

The engine counts `delivered_as_planned`, `delivered_with_deviations` and `under_delivered` all as "delivered". The converter keeps them apart for display: the label text for a lesson built on `under_delivered` or `delivered_with_deviations` says how it was delivered, with no new threshold and no change to the verdict (built: `lessonLabelText`, which no screen shows yet). (`requireDeliveryRecorded: false` in a v2 bar would still not let an unrecorded delivery through the engine; the converter refuses a bar that sets it false until the engine is changed on purpose.)

## 5. What is not proposed here

- `minimumNonoverlap`, `maximumBaselineTrend` (D2: simulation only).
- Any change to the engine, the approved v1 file, the ratification route, or `assertApprovedBar`.
- A value for the three follow-up weeks, regression and recheck: they stay as the v1 bar states them.
- Calling the converter from the lesson evaluator (not wired; D5 keeps the lesson bar unratified until D2 and the converter exist. Since built: the save takes the v2 set, and the converter is still not wired).

## 6. Test plan for the build PR (later)

1. Golden vectors, in the style of `research/sim/golden/*`: a ratified fixture bar in, the three policy objects out; every refusal; abstain on a missing or unratified bar.
2. A test that the converter holds no numeric literal of its own (every number traced to a bar field).
3. A pg test that a bar ratified through the real route converts, and an unratified row abstains.

## 7. Sources and what was checked

| Source | Use | Checked |
| --- | --- | --- |
| `learningPolicyApprovedV1.ts`, `learningPolicies.ts`, `patterns/lessons.ts`, `patterns/types.ts`, `patterns/inference/singleCase.ts` at `8d17c86a` | the fields and the engine's reads | OBSERVED |
| `OWNER_DECISIONS.md` OD-2026-12-20-004 (D2, D3, D4, D5) | the rulings | OBSERVED |
| Local report `HABIT-AND-LESSON-THRESHOLDS-2026-10-18.md` (rows C1-C5, P1, its "Not found" list) | what the v1 numbers rest on | REPORTED (read, not re-derived; the report calls most numbers professional conventions) |
| Kantak & Winstein 2012, *Behav Brain Res* 228(1):219-231 | direction of the delayed-retention rule | existence and abstract only |
| Stokes & Baer 1977, *J Appl Behav Anal* 10(2):349-367 | generalization must be checked | existence and abstract only |
| WWC Procedures and Standards Handbook v5.0, ch. VI | demonstration counts behind the approved labels | NOT re-checked here (a 2026-12-21 search returned the v3-era three-demonstration rule and could not confirm v5.0's wording; the report cites WWC 2022 p.112 for it, REPORTED) |

## 8. The label step (`lessonLabelStep.ts`)

One pure module, no database and no clock. `decideLessonLabel` says which label a lesson may carry and why (calls A to F); `watchLessonLabel` says whether it still stands, which follow-ups held and whether a re-check is due (calls C and F to Q). **`lessonJudgement.ts` asks (8d), nothing calls that yet, no row carries a label, and the three lesson holds stand.** Item 8133202229 and its GO, 8133712546 (both on issue 3013), ask for it. It changes no approved value.

### 8a. How a label is given

- The label belongs to one lesson: one current execution, judged by the engine once, at its look. The answer is its label or none, with every reason for each label not reached.
- **A demonstration** is a lesson the engine found `eligible` under this bar version, whose pattern snapshot was `established` when it began and whose bars are still in force (SIA-23; `pilot.knowledge_ladder_established_when_begun`).
- **`improved_after`** needs that one lesson. It claims no cause, so other lessons may overlap it.
- **`likely_worked`** needs 2 and **`worked_replicated`** 3: this lesson and earlier ones like it (call A), each staggered (call B), each with a delayed probe that held (calls E and F).
- Lessons that did not count are listed with their reasons and block nothing. The bar misses most lessons that work (`SHADOW_LESSON_BAR_V2.md`), so "no effect" is not failure.
- It refuses a behaviour that is better when it shows more often (OD-2026-12-27-006), and any record of another gym, athlete or behaviour.
- **The caller hands in every current execution of the behaviour**, undelivered ones too, each with its look made from the record as it now stands. A lesson left out can hide an overlap. A look made before the lesson's start, or with a reading on the wrong side of it, counts for nothing (`LOOK_OUT_OF_DATE`).
- **Each look carries `baselineFrom`, the start of the baseline window it was given:** the bar document's "every session in the 84 days counted back from the last session before the lesson, and no older one" (`SHADOW_LESSON_BAR_V2.md:301`). The last session is the last one with **any** coded reading, counting or not, and every reading before the lesson's start. The days are gym days, as the values were tested (`research/sim/ppbf_sim/lesson_series.py:44`): the window starts at the gym's midnight that begins the 84th day before that session's own. If only sessions that count set it, a change in who counts would move the window, and with it a take-back (call O; App Overwatch, 8142502039). The baseline is every whole session from there to the lesson's start; one that a reading, counting or not, puts on both sides of either end is left out, of the look too (8d, step 2, says how). `patterns/lessonCalibration.ts` is given the same `baselineFrom`: it gives an older reading no verdict. `baselineFrom` is a full instant, as `toISOString` writes it. A look with an older reading, or no such window, counts for nothing (`LOOK_OUT_OF_DATE`). When a session compared for a lesson behind the label turns out to have begun before that lesson's window, the watch refuses, also as `LOOK_OUT_OF_DATE`. So it does when one turns out to have a reading on each side of the lesson's start.
- **The caller must tie each look to its own execution, judged with the behaviour's own direction:** the engine's result carries neither, so this step cannot check it. A lesson the evaluator leaves without a look stays open and stops the stronger labels of the lessons after it (8c).
- **The evaluator keeps the limits of the bar document's section 9** (a start within 8 sessions of the tier, 5 to 10 after points, and the rest). This step does not check them, so its label is right only for a lesson inside them.
- **What the engine does with the calibration it is handed** (`patterns/lessons.ts`, input `calibration`). It gets every reading and a verdict for each. Only a counting reading adds to transfer, retention or the two compared lists; any reading can still block; an attempt where the rulings collide blocks the lesson (`LESSON_ATTEMPT_HELD`), and so does a reading handed in on the wrong side of the start (`OBSERVATION_OUTSIDE_PHASE`), an id used twice (`DUPLICATE_OBSERVATION_ID`) or a time nobody can read (`INVALID_TIMESTAMP`), because the verdicts were worked out with it and the engine leaves it out. So does a reading after the start with no verdict, or an attempt where only some readings have one (`LESSON_READING_WITHOUT_VERDICT`): the verdicts were worked out from other readings. The engine is given no `baselineFrom`, so the caller leaves out a session across the window's start, unless it reaches the lesson (8d, step 2). Transfer then counts only once the athlete improved in the trained setting: of the attempts the two lists count there, the share that shows the behaviour is smaller after the lesson than before when less often is better, and larger when more often is, with at least one on each side (`NO_IMPROVEMENT_IN_TRAINED_SETTING`; App Overwatch, 8149460254, an AI call).
- **The review has a cutoff of its own** (input `reviewedBy`). The look bounds every reading; a coach may write the review later, up to the night it is read. A corrected review is read on the same look, so it can give or withdraw a label without letting any later reading into the look. Later readings act only through the watch, below.

**The two compared lists are never stored as they are.** The engine's result now has `compared`: the attempts it counted before and after the lesson, each with only a reading id, a session, a time and a coded result. They let the label step read sessions without repeating the engine's rules. The ladder row's `evaluation` holds "ids and reason codes only" (`infra/azure/pilot_slice_postgres_knowledge_ladder_migration.sql`), so the evaluator must leave `compared` out of it.

**How a label is watched.** The evaluator asks again with a time and the five things below. The answer is worked out from the whole history each time.

- **Every reading of the behaviour**, counting or not, and for each lesson behind the label the ids that count: `patterns/lessonCalibration.ts` gives a verdict per reading and says not to shorten the list. A reading that does not count takes nothing back and answers nothing, but still shows that a session was under way at the look. That file's verdicts depend on the lesson's start, so each lesson has its own set. No bar says how long after a lesson a coach pair stays current; that was the evaluator's to settle, and it asks again each night (8d, step 6). When a reading a look compared is missing, revised since or no longer counts, the step refuses (`LOOK_READINGS_NOT_COUNTED`); it does too when no session is left to count in the baseline window, as when a saved take-back named each as not counting (call O), under a name of its own (`NO_BASELINE_SESSION_COUNTS`). The label is then neither standing nor taken back, and a saved take-back stays. **On any refusal, the evaluator shows no current label, and an earlier `standing` row is not read as current.**
- **`saved` from the last answer**, for this lesson and each earlier one behind the label, whole. The evaluator stores each answer's `saved` in place of what it had and hands it in next time. It holds every take-back so far, those that no longer hold included; the step says in `takenBack` which hold (call O).
  - A refusal gives no `saved`: what was stored stays.
  - A corrected lesson record gets a new execution id (`correctExecution`, `interventionExecutions.ts`) but is the same lesson, so its take-backs are handed in under the new id.
  - Each names every reading from `baselineFrom` on, counting or not, of the whole sessions up to the one it was found in, with the verdict it was first given. An older one has no verdict yet, so it is named only once a correction brings it into the window. The set grows: what is coded there later joins it, with its verdict then. It holds ids, a time, the follow-up's week and that yes-or-no mark only.
  - One that cannot be read (a time that is no time, no reading named, a reading without its id, session or verdict, a week that does not fit its rule, or a value that is no list, a stored null included) is refused (`SAVED_TAKE_BACK_UNREADABLE`).
  - Each session a relapse shows in has its own, so correcting one hides no other.
  - `relapsed` gives only ids. To have an earlier lesson's take-backs to save, the evaluator watches every labelled lesson under its own id, even after its watch has ended.
- **The bar the look was judged under**, not the newest one. Under another, the label reads `OTHER_BAR_VERSION` and goes.
- **The look as it was timed.** The engine is re-run at the look's own time, never a later one: its own blocker for a fault that came back needs only one fault (`patterns/lessons.ts`).
- **The days with a recorded visit, from the lesson's start on**, so that time away is not counted from too early.

What comes back:

- `standing`; `taken_back`, with each rule that did it and when; or `watch_ended`, which is not to be shown as current. `decision` still holds the label earned at the look, and `stuck` what the follow-ups showed, so a screen must read the standing first.
- Only whole sessions after the look can take a label back, and only up to the next lesson's start.
- `patternEstablishedWhenBegun` is handed in as it stood when the label was written. A bar replaced later stops a new label and takes none back (SIA-23).
- The evaluator asks once a session is finished. A session still being coded can read worse than it ends.
- **When another lesson's start is not known, the history cannot be read** (`OTHER_LESSON_START_UNKNOWN`). The label in `decision` can then be a weaker one, and `takenBack` and `relapsed` can lack a relapse that was not saved before. The evaluator must not write that label, `takenBack` or `relapsed` over what it had. It still stores `saved`, which drops nothing.
- Chances recorded at the same moment are taken in the order of their reading ids, however that moment is written.
- The readings carry coaches' account ids, which the check that the same coaches recorded both sides needs. The answer carries none.

### 8b. The calls

AI calls under OD-2026-12-20-003, not the owner's words. Two AI reviewers agreed on A to J. App Overwatch accepted A to J and asked for K to N to be listed (8133712546). It then ruled on L and N to Q after the review of the built step (8138610715).

| call | options | pick and why |
| --- | --- | --- |
| **A. The same lesson** | (a) any lesson on the behaviour; (b) the same protocol, any version; (c) the same protocol version | **c.** Three different drills that each worked once replicate nothing, and a revision can rewrite the drill |
| **B. Staggered** | (a) different start times; (b) a number of days apart; (c) no other lesson on the behaviour is open at any time from this one's start to its look | **c.** It invents no number, and one improvement cannot be credited to two lessons. A lesson is open from its start until its look or its recorded end, whichever is later. A look that finds nothing still closes it. One never looked at, with no recorded end, or whose end cannot be read or is before its start, stays open (`OTHER_LESSON_OPEN`): closing the record writes an end, so one with none is taken as still being delivered. A record corrected to closed without an end stays open here until its end is added. One whose start is unknown stops the stronger labels (`OTHER_LESSON_START_UNKNOWN`). One recorded `not_delivered` is no lesson |
| **C. An earlier lesson that relapsed** | (a) no longer a demonstration; (b) still one, and the answer says it relapsed | **b.** Its effect was found at its look. Under (a) a second lesson would usually have nothing to build on, because its pattern normally has to be `established` again (INFERRED) |
| **D. The engine's answer for `improved_after`** | (a) `eligible`; (b) `eligible` without transfer and retention | **a.** The approved set requires both (`lessonPolicyApprovedV2.ts`). With no recorded end the engine counts retention from the start, so a lesson whose end was never recorded can read `improved_after`: that label claims no cause and needs no delayed check |
| **E. Which demonstrations need a probe** | (a) every one counted; (b) any one | **a.** The stricter reading of "2 staggered + a delayed re-check". No record marks a reading as a probe, so it is the first coded session (one with an attempt the coaches do not dispute) from 24 hours to 7 days after the lesson's recorded end. With no end it is still being delivered, so nothing is a delayed check on it (`LESSON_NOT_ENDED`) |
| **F. A probe or follow-up holds when** | (a) it shows no fault at all; (b) its session's fault rate is better than every baseline session's | **b.** The bar's own "inside the baseline range", for one session. If a baseline session had no fault, nothing can be better: `BASELINE_RANGE_REACHES_ZERO`, and the stronger labels abstain |
| **G. The range for 3 faults in a row** | (a) any 3 faults in a row; (b) only in sessions back inside the baseline range, or worse | **b.** The approved words are "back inside the baseline range" (`learningPolicies.ts`). A clear chance, or a fault in a session outside the range, breaks the run. A disputed attempt is skipped. When a baseline session had no fault the range reaches zero, so any 3 faults in a row count |
| **H. When the effect rule is read again** | (a) after every session; (b) at the follow-ups | **b.** The times are fixed beforehand, and fewer looks take back fewer labels wrongly. The same baseline is set against the latest 5 sessions since the look; fewer than 5, a split verdict, or different coaches or times of day is not regression (D26) |
| **I. How far a label drops** | (a) one step; (b) altogether | **b.** Every label says the athlete is better after the lesson, and regression says that no longer holds |
| **J. Getting it back** | (a) when readings improve again; (b) only by a new execution, at its own look | **b.** (a) would judge the same lesson twice. A correction of what took it back is not readings improving: see call O |
| **K. Which settings the 3 faults are counted in** | (a) the trained setting only; (b) any setting; (c) 3 in a row within any one setting | **b.** The bar names no setting, and the engine's before and after series are not split by setting either (`patterns/lessons.ts`). Its limit: clear chances on the bag between sparring faults break the run, so a fault back only in sparring can be missed |
| **L. When another lesson on the behaviour starts** | (a) keep watching the first; (b) the watch ends; (c) the label drops | **b.** Later readings could be the new lesson's doing, so they can neither take the first label back nor support it. The label then says `WATCH_ENDED_BY_NEXT_LESSON`: earned, no longer checked, not to be shown as current. That holds for any lesson that starts after this one, even before this one's look: (a) only one still open at the look, or (b) any; **b**, accepted in 8138610715. If one that started earlier was still open at the look, or a start is not known, the label says so from the start. One that closed at the very moment of the look was not open. A session after the watch ends answers no follow-up either: a follow-up still open then reads as not checked, never as held. One recorded `not_delivered` ends nothing |
| **M. Which session answers a follow-up** | (a) one a coach marks; (b) the first coded session from its due time until the next is due; (c) the nearest session either side | **b.** No record marks one, and the first cannot be chosen for its result. Weeks 1, 4 and 12 count from the lesson's recorded end. With no end, no follow-up is due or answered (`LESSON_NOT_ENDED`), so the lesson is never `stuck`. A session before the look can answer one but never takes a label back. With none, it is `missed`. Week 12 has no next one, so it stays `due`, and the answer gives the date of the session that answered it. When all three held, the lesson is `stuck` (`learningPolicies.ts`) |
| **N. Days away** | (a) no coded reading of the behaviour; (b) no recorded visit in attendance; (c) only days marked absent | **b.** An athlete can train for weeks without this behaviour being coded. A day with no mark is "not marked", never an absence, so 14 days means "14 days since the last recorded visit", and it only prompts a re-check. A day with a coded reading counts as a visit, because the athlete was there. Back at the gym, the prompt stays until a session with a reading that counts for this lesson. The two parts beyond the first pick are ruled in 8138610715. *Which days are visits:* (a) attendance only; (b) recorded attendance or a coded reading, counting or not. **b**: either one is enough, so when they disagree it was a visit. *When the prompt clears:* (a) at the first visit back; (b) after a session whose readings count for this lesson. **b**: a session by coaches who do not count ends the absence but leaves the prompt |
| **O. A saved take-back after a correction** | (a) it stays for good; (b) the evaluator decides when to leave it out; (c) the step compares what it rested on with today's record; (d) the step works it out again each time, on today's record. For who counts: today's verdicts, or the verdict each reading was first given | **d, with the first verdicts** (App Overwatch, 8138610715, 8138763341, 8139063388, 8139350869, 8139932687, 8140238930 and 8142502039). **Only a change to the record moves a take-back; a change in who counts never does, in either direction.** The record is the baseline, start, end, look, other lessons and readings, one coded late or a session going on included. If it still holds, it stands; if not, it is dropped. A reading a saved take-back names keeps the verdict it was first given, for the whole watch of that lesson, and so does the same coach's revision of it. Any other reading has today's, another coach's contrary reading included. The baseline is every whole session in today's window (8a), with those verdicts: who counts does not move the window, and a correction that does is followed both ways. The same coach's revision takes the place of what it replaces, and an attempt two coaches dispute is left out, as in the look. When another lesson's start is not known, nothing says which came first, so a saved one stands on the starts that are known. **One limit is left (8c):** a lapse can take a label back when nothing was ever saved |
| **P. Which readings count** | (a) hand in only those that count; (b) hand in all, with the ids that count for each lesson | **b.** Accepted in 8138610715. `patterns/lessonCalibration.ts` says not to shorten the list: a reading that does not count still shows where a session lies in time |
| **Q. A look that can no longer be checked** | (a) keep the label standing; (b) refuse; (c) take the label back | **b** (`LOOK_READINGS_NOT_COUNTED`). Accepted in 8138610715. When no baseline is left it is `NO_BASELINE_SESSION_COUNTS`, a name of its own since 8149048250. Nothing could take such a label back, and nothing shows a relapse either |

### 8c. What these rules cost, and what they cannot reach

Nothing here changes a limit or a ruling. The labels abstain as the rulings ask; these are facts for the end-of-build review.

- **Under the approved limits, a first lesson that brings the fault below about half of the chances shuts out `likely_worked`.** A second lesson needs its pattern to be `established` when it begins, which takes the fault in at least 90% of the last 84 days' coded chances. The first lesson's good sessions are still in those 84 days, because the second must start within 8 sessions of the tier. Two assumptions: about the same number of chances each session, and the ladder saved between the two lessons. Without a save, the older `established` snapshot is still the current one (`pilot.knowledge_ladder_snapshot_when_begun`), and this limit does not bite.

| fault share after each lesson | second lesson passes and its pattern is established, of 18,000 | the builder's own run, of 18,000 |
| --- | --- | --- |
| 0.1 | 0 | 0 |
| 0.3 | 0 | 0 |
| 0.5 | 23 | 15 |
| 0.7 | 46 | 46 |

- **`worked_replicated` cannot be reached** once the 8-session limit and call B are put together. Lessons may not overlap, and each look needs at least 5 sessions after its lesson, so a third always starts too late.
- **A lesson that never gets a look, or never gets an end recorded, stays open for good (call B).** It stops `likely_worked` and `worked_replicated` on every later lesson on that behaviour until its record is completed. A lesson saved without a setting never gets a look, because `patterns/fromLedger.ts` turns it away (`NO_TRAINED_TASK_CONTEXT`), and neither does one with no coded session before it, or one whose readings never count. By call L it also ends the watch of those later lessons from the start, `improved_after` included, so none of their labels can be shown as current. A lesson saved with no start stops the stronger labels of the lessons before it too.
- **A lapse can take a label back when nothing was ever saved.** If a clear chance that stops counting stood between other coaches' faults, those faults are in a row without it. Once a take-back is saved, the verdicts it names are fixed (call O); a session after the last one it names is still read with today's.
- **A reading with a wrong date can hide a relapse from the watch.** Only whole sessions after the look can take a label back, so a relapse session with one chance dated before the look is not read. A coach types that time, only a future one is refused, and a revision keeps it.
- **A reading with a wrong date can drop a baseline session.** One that a reading, counting or not, puts before the window is left out whole (8a). If it was the clear session that showed no effect, the lesson can pass without it.
- **When lessons on a behaviour overlap, the earlier one's label is never shown as current (call L).** Its watch ends when the next lesson starts, `improved_after` included.
- **Three faults in a row takes back labels that still hold.** At 2 chances a session and a steady fault share of 0.3 after the lesson, 10.1% are taken back within 5 sessions and 32.9% within 20; at 0.5, 34.9% and 80.1%. At 5 chances and 0.3 it is 15.0% and 43.4%; at 10 chances, 1.5% and 3.9% at 0.3, and 18.5% and 48.1% at 0.5. A full relapse is caught 99.6% to 100% of the time within 5. (The builder's PLAN, 8133505556; the relay's run came within about 3 points, 8133662454.)
- **Reading the effect rule again takes back labels that still hold.** At 2 chances a session, one follow-up takes back 36.7% to 40.7% of them when the fault share after the lesson is a steady 0.3, and 76.6% at 0.5 (the builder's own runs: 37.2% and 75.9%). At 10 chances and 0.5 it is 1.8% (1.4%).

*Where the numbers come from: made-up lessons run through the repo's `assessRulingC` with the approved v2 values and independent chances. First table, the relay's set-up, which the builder repeated with other random numbers: 6,000 first lessons that passed at each of 2, 5 and 10 chances a session; 24 baseline sessions at a share of 0.95, 5 after the first lesson, 3 relapse sessions at 0.95, 5 after the second; the second baseline and the 90% share both read the last 25 sessions. Effect rule: 10 baseline sessions, 5 after, then the next 5; 4,000 a cell (the 40.7% run had fewer). Three in a row: 1,000 to 1,500 lessons a cell that passed ruling C, 10 baseline sessions at 0.95. The relay's figures are in 8133662454. The engine's other blockers, the tier's other minimums and the 8-session limit are left out, and most of these only make labels rarer. A rough guide, not calibrated rates.*

### 8d. The evaluator's judging (`lessonJudgement.ts`)

Pure: the record of one athlete and one behaviour in, every lesson's answer out, as of the end of the last closed gym day. It saves nothing, and nothing calls it yet. The rules are the answers in 8149460254 and 8150185239 (issue 3005), AI calls for the end-of-build review.

1. **The bar and the direction.** No lesson bar in force, one the converter refuses, or a behaviour that is not better when it shows less often: nothing is judged, by name.
2. **The window** (`lessonTestedRange.ts`, 8a's rule). A session is of the day most of its readings are on, or the day before when it ran past midnight. When as many are on each of several days, the last session may have been held on any of them: **the lesson is judged under each, and a label stands only when every one gives it** (8167520075), beside every look of the lessons around it. A session with one reading, or most of its readings, on a wrong day cannot be told from a right one. A session across its start is left out whole, unless it reaches the lesson: by what was made by the time asked about: then the engine is given all of it, so that a fault or a held attempt in it can block. Nothing in it counts, for either series, transfer or retention. A failed capture places no session. A lesson with no session before it has no window, so no look (`NO_SESSION_BEFORE_LESSON`).
3. **The look:** the end of the first gym day by which 5 session points after the lesson count, on that day's own verdicts. Until then `NO_LOOK_YET`. A coach pair that lapses later does not move it.
4. **The engine's answer at the look, and at no later time,** always with calibration verdicts, worked out from the very readings it is given. The coach's review may be written up to tonight; until it is, the lesson reads `review_missing`.
5. **The tested limits.** Each one the lesson is outside joins the engine's blockers under its own name. The lesson is still looked at, so it closes. When its pattern was not `established` as it began, the engine says so, and the sessions since the tier are not counted.
6. **The label step,** for every lesson with a look, with every reading of the athlete's, replaced ones too, and with whose readings count asked again tonight. A pair that lapsed suspends the label (`LOOK_READINGS_NOT_COUNTED`); it takes nothing back.
7. **An execution whose protocol names no behaviour** is given to the label step as a lesson with no known start, while it was open at any time from the lesson's start on. It stops the stronger labels and ends the watch. This is asked of each lesson by itself, so it can rule out an earlier demonstration and leave the lesson after it alone.

**Replaced readings** are dropped before the engine and go to the label step only. A reading is replaced only by the same coach's revision of the same athlete's same moment, and never by a failed capture. Anything else that names it leaves it in, and it can still block. So does a coach's correction of a failed row that named it: it names the failed row, not the reading.

**A bar replaced after a label was given** (answered in 8162507533, issue 3005: 8a stands). 8a says such a label is watched under the bar it was judged under, and that a pattern or calibration bar replaced later takes none back. This judging knows only tonight's record: it judges every lesson under the lesson bar in force, and takes `patternEstablishedWhenBegun` as the database answers it now. Until a label is saved there is none to keep, so PR 6, the first step that reads a saved row, watches a saved label under the bar its row names and keeps the answer it had then.

**Sessions past midnight.** One is in the weeks of both its days, and when the tier was reached on the day it began it counts as after the reach. Both can only turn more lessons away (accepted in 8167520075).

**What it costs to run.** The look and the first reach of the tier are asked for day by day, and each asking is a run of an engine over the gym's reports of the behaviour. These bound the runs, and none changes an answer:

- An engine is asked once for each state of the record it reads. For the tier a coded day can be two states, because readings also leave its 84-day window. A day on which neither happens is none.
- The look is not asked for before the fifth coded session after the lesson. Each lesson has its own look; the tier's answers are shared by all the lessons of the night.
- The search for the first reach ends when it is found.
- An uncertain last session adds one judging for each further day it may have been held on. At worst that is one for each day with a reading of a session that ties, so a lesson's look costs that many times as much; the tier's answers are still shared. The label step then runs once for each combination of the lessons' looks, with no more engine runs.
- The tier engine does not run when all that was coded in the window has too few sessions or settings for it, nor for a lesson that began without an `established` snapshot.

Measured on made-up records in the builder's container, for one lesson of one athlete. Every athlete is coded twice a week, six chances by two coaches:

| record | reports of the behaviour | tier reached in the first weeks | tier never reached, lesson near the end | never gets a look, lesson a third of the way in |
| --- | --- | --- | --- | --- |
| half a year, 4 athletes | 2,496 | 0.5 s | 5.9 s | 2.3 s |
| half a year, 11 athletes | 6,864 | 0.9 s | 10 s | 4.1 s |
| two years, 2 athletes | 4,992 | 1.0 s | 22 s | 6.1 s |
| two years, 11 athletes | 27,456 | 2.8 s | 116 s | 49 s |

The middle column is the hard case: today's record never gives the tier, though a saved snapshot does, so every new state of the record before the lesson is asked. The last is a lesson whose coach never counts; it has a few reports fewer. **The nightly job must keep time in mind when it calls this:** on a long record such a lesson costs minutes, every night. Much of it is `gymDayIso`, which builds a formatter on every call; `lib/gymTime.ts` is part of the pattern engine's saved version (`tiers@4`), so it is not changed here.

No outside source was opened for any call in this section, and none is cited.
