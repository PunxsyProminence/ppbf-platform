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
| labels, follow-ups, regression, recheck | `labels`, `followUpWeeks`, `regressionAfterConsecutive`, `regressionWhenEffectRuleFails`, `recheckAfterAbsenceDays` | not engine inputs; consumed by the knowledge-ladder step (D3) that names `improved_after`, `likely_worked`, `worked_replicated` (INFERRED: `lessons.ts` has no demonstration count) |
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
