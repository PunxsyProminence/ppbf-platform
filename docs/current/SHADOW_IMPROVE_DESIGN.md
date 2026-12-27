# SHADOW: from "find the problem" to "find the most efficient next step" (design only)

**Status: DESIGN. No code, no migration, no number set, nothing in force.** Work item ALGO-IMPROVE-DESIGN (issue #3005, comment 8101310934; GO 8107008694). Read at main `8c6ac2a17de9893e5b774dfec378f971bf06d4a6`, 2026-12-27.

The owner, 2026-12-26, as quoted in the work item: *"ok we are not just looking for problems and gaps in training we are also looking for efficient improvment in the athlete"*.

**Labels.** OBSERVED: read in the code, with file and line. INFERRED: reasoned from that. UNVERIFIED: not checked. Section 2's rows are OBSERVED unless marked. An outside claim carries a mark like [U3], which points to section 11.3. **No outside source was opened for this document**, because the session's network refuses them, so every [U] claim is UNVERIFIED.

**Paths.** `pilot/` is `apps/web/src/server/pilot/`, `infra/` is `infra/azure/`, `OD` is `docs/current/OWNER_DECISIONS.md`.

## 1. The answer in one page

**Build Option A.** For one athlete and one target, the app shows what has improved and what it cost in sessions, minutes and load. When a coach asks, it drafts the next options. It orders them only when this athlete's own record supports an order. The coach picks, and the pick becomes an intervention that the existing machinery judges.

Five things a reader should know first:

1. **It will often say "not enough evidence to order these".** One before-and-after comparison needs 5 readings on each side under the approved bar (`pilot/learningPolicyApprovedV1.ts:64-65`). An order needs comparisons for at least two options. The unordered list is useful on its own, so it ships first.
2. **The "did it work" verdict cannot do the ordering.** In the simulated conditions it finds about 7.9% of real one-SD improvements (`OD:827`). It stays the only thing that can say an improvement is supported. Ordering uses a separate estimate, which may never be worded as "worked".
3. **Today nothing records which drill or workout an intervention was.** A screen can record only one of nine settings (`pilot/interventionExecutions.ts:54-59`). Without that link nothing can be learned about a drill, so it is an early build slice.
4. **The app orders options only inside one target.** It never says one skill is worth more than another. Options it cannot measure stay on the list, marked "not measured", and are never placed below the others.
5. **No order is switched on until a pre-registered simulation passes**, and the simulation is written so that it can fail (section 8).

Two product questions go to the owner (section 11.1): using other athletes' records, and suggesting nutrition numbers. The first build needs neither answer.

## 2. What exists today

### 2.1 The survey, checked

| The item's survey | Found at this main |
|---|---|
| Seven rules find a gap (`progressionSuggestions.ts:145, :690`) | Correct. `deriveSuggestions` is at `:145`, the seven rule names at `:64-71`, the database read at `:690`. A coach confirms: suggestions are computed and never stored (`:33-38`) |
| SHADOW drafts a text proposal | Correct, and narrower than it sounds. A coach picks a stored formula result and asks a question (`pilot/shadowCoachRecommendation.ts:419-432`). For a minor it stops when any coach-set limit is missing (`:552-561`) |
| Nothing picks or adjusts a workout | No code was found that does. A coach issues a template, and each step becomes a drill assignment (`infra/pilot_slice_postgres_workout_issues_migration.sql:81-106`) |
| A coach picks a drill from a plain list | Correct. The list is ordered by category and name (`pilot/drills.ts:184`) and the gap does not filter it (`apps/web/app/coach/progression-intelligence/page.tsx:1605-1609`) |
| "Easier drill" links, no ranking | Correct: alphabetical, "no count, rank or order of its own" (`pilot/drillEasierLinks.ts:92`) |
| The coach types nutrition targets and a meal plan | Correct (`pilot/athleteNutritionTargets.ts:16-19`) |
| The nutrition warning rules have no caller outside a test | Correct for `evaluateRules`. Two server files import other parts of that module, and one is the loader that would feed it, `loadRecoveryInputs` (`pilot/nutritionRecoveryRules.ts:109`). Only tests call the loader |
| Nothing measures or ranks what made an athlete improve fastest | No code was found that does (searched `pilot/` by name) |
| Minors' limits include contact (`athleteMinorLimits.ts`) | **Different.** That file holds heat minutes, weight-cut percent and supervision (`pilot/athleteMinorLimits.ts:49-53`). Contact is in `pilot.athlete_contact_caps` (`pilot/athleteMinorLimits.ts:19-21`) |

### 2.2 Facts that shape the design

- **A higher tier is not always better.** Improvement is read as a recorded "not shown" (`pilot/patterns/lessons.ts:246-253`), because every behaviour was taken to be a fault. For a fault, reaching `established` means the fault is better proven. Main stores no direction. #3085 adds one: `decrease`, `increase` or not said.
- **A closed gap is a status change.** `moveProgressionGap` sets `completed` on a coach's word (`pilot/progression.ts:970-1030`). It reads no measurement.
- **Only one kind of gap can be judged:** Rule 7, raised on energy (`pilot/gapOutcome.ts:105-122`). "No improvement shown" is never failure (`:48-53`).
- **The lesson path is held** (D2 and D5, `OD:943, :946`). The three lesson labels are D3's (`OD:944`), and no lesson is judged today.
- **Test-day numbers carry no error size.** `minimal_detectable_change` is empty until a reliability study supplies it (`infra/pilot_slice_postgres_assessment_protocols_migration.sql:53`), and the code claims no smallest real change (`pilot/assessmentResults.ts:36-38`).
- **Minutes of drill work are planned, not measured** (`pilot/athleteDrillExposure.ts:12-16`). Session minutes and effort are measured, by the athlete's own report (`pilot/weeklySessionLoad.ts:42-45`).
- **Exposure is "never a dose scalar"** (`infra/pilot_slice_postgres_intervention_protocols_migration.sql:11-15`). It is recorded by dimension: sessions, rounds, minutes, repetitions and four more (`pilot/interventionProtocols.ts:18-21`).
- **Harder is not better by itself.** The scaling manual in the drill library says: "Harder is only better if the target behavior still appears" (`infra/pilot_slice_postgres_drill_library_v3_migration.sql:49-51`).
- **Approved proposals already cover nearby ground.** The owner approved the fourteen engine proposals as proposals; thresholds inside them are not ruled (`OD:11960, :11974, :11979`). Proposal 021 rules out fitness-fatigue modelling, any single "adaptation score" and any comparison between athletes (`docs/capabilities/proposals/engine-unlock/021-adaptation-engine.md:19, :25, :77`). This design keeps to all three.

### 2.3 Rulings this design rests on

| Ruling | Words relied on | What it means here |
|---|---|---|
| OD-2026-09-21-001 (`OD:20250-20255`) | "The AI teaches and drafts; coaches decide. The in-app AI never diagnoses." "If a limit is missing, the AI asks for it. It does not fill in a default." | Drafts only; section 6 |
| OD-2026-12-20-001 (`OD:988-998`) | "worked" only when both tests agree | The only route to a claim |
| OD-2026-12-20-004, D2 to D5 (`OD:943-946`) | Values come "only from a simulation"; existing labels and ids are reused | Sections 7 and 8 |
| OD-2026-12-20-003 (`OD:966-968`) | "A decision two AI reviewers agree on is made"; "no invented numbers" | Section 11.2 |
| OD-2026-10-17-022, item 2 (`OD:10359`) | Lessons and patterns "are seen by staff only, for now" | Everything here is staff-only |
| OD-2026-10-17-024 (`OD:10310`) | A recommendation is "coach-requested and evidence-backed"; "An automatic trigger is not ruled" | Options are drafted when a coach asks |
| OD-2026-10-17-018 | No weekly contact number | Contact is never load, and never a cost |
| OD-2026-11-17-004 | No load ratio for under-18s and their parents (a proposal for a later lane) | No ratio of load to a usual week is made here |
| OD-2026-10-06-024 | Holds are "Warn only" | The app declines to draft; it never blocks a coach |
| OD-2026-11-11-002 (`OD:8181-8188`) | "richer views of their OWN record (never cross-athlete comparison)" | Own record first; Question 1 |

SIA-14 (App Overwatch, comment 8036829339): "two tracks, by design". This design does not need check-ins to feed patterns. It shows the two tracks side by side and never mixes them, so there is no question to ask.

## 3. Improvement as its own signal

### 3.1 What counts

Each kind is shown with its own name. They are never added into one score.

| Kind | Source | What it can say | What it cannot say |
|---|---|---|---|
| **Supported improvement** | Ruling C on a gap (`pilot/gapOutcome.ts:214`), and later a lesson label | "Readings were better after, and both tests met their bar" | What caused it, or that it will last |
| **Measured change** | The same readings with an uncertainty range (section 4) | "Between this much and this much better" | "Worked" |
| **Behaviour moving the right way** | Tier with stored direction (#3085). For `increase`, a tier reached. For `decrease`, a tier lost because the latest chances were misses | "Shows more often" or "shows less often" | Anything, when no direction is stored. A tier can also be lost because evidence got old or a coach pair stopped counting; neither is improvement |
| **Holding in live work** | `classifyTransfer` (`pilot/falseProgress.ts:59-79`) | "Holds in practice and live" | It is per kind of measure, not per drill, until attempts name one (#3084) |
| **Test-day change** | `pilot.assessments` (`pilot/assessmentResults.ts:610`) | "Jump went from X to Y on these dates" | That the change is bigger than test error [U7], or came from training rather than growth [U13]. Height is shown beside it for staff |
| **Load carried with readiness held** | Weekly load and coverage, and wellness declines (`pilot/weeklySessionLoad.ts:243`; `pilot/wellnessTrend.ts:123`) | "Load rose and energy and soreness did not get worse" | That the athlete is fit for more. No clearance of any kind |
| **Coach's judgment** | Gap marked done, objective met, skill rating, outcome review | "The coach judged this met" | It is not a measurement, and is labelled as the coach's |

**Learning is not the same as practising well.** A gain seen only in the setting where it was trained is marked "in practice only". Fast practice gains can fail to last or to transfer [U9], and the code already says so (`pilot/patterns/lessons.ts:9-16`; `pilot/falseProgress.ts:4-10`).

### 3.2 Four answers for a target

A target is one behaviour with a direction, or one repeated measure. A rule gap does not name a behaviour, so the coach picks the target when asking.

| Answer | Needs | Words for the coach (draft) |
|---|---|---|
| **Improving** | The whole range for the change is on the better side of zero | "Better than before: between … and … over 6 sessions." |
| **Ready to try the next step** | All of: the change is improving or the skill is already at the level the step was for; it shows in at least one setting where it was not trained; energy and soreness are not in decline, with enough answers to know; the latest step was delivered | "Holding, including where it was not trained. The next step may be worth a look." |
| **Not moving** | Enough delivered work, and the whole range is below the smallest change that matters | "Little change after 8 sessions." |
| **Not known** | Anything else, with the reason | "Not known: 3 of 5 readings after the start day." |

- **"Not moving" is not "no improvement shown".** Ruling C misses most real gains at these counts, so its negative answer cannot mean stalled. "Not moving" needs evidence that the change is small. Until the smallest change that matters is set for a measure, this answer stays off for that measure.
- **"Ready to try the next step" is a prompt to look.** It is not readiness to train, medical clearance or permission for contact. A step up in contact is never drafted from this signal; a coach starts that by hand.
- **A missing input gives "not known"**, never "ready". That covers no direction, unrated sessions, no check-ins and no delivery record.

## 4. Efficiency

### 4.1 The unit of learning

An **episode** is one option, delivered to one athlete for one target, with readings before and after. It counts only if:

1. the option is recorded (new, section 7) and delivery is recorded as something other than `not_delivered` or `unknown` (`pilot/interventionExecutions.ts:23-26`);
2. it has the approved 5 readings before and 5 after, and the readings that raised the gap are left out of "before", as `exclude_trigger` does (`pilot/gapOutcome.ts:29-31`). A group picked for low scores tends to improve with no treatment [U5];
3. no other intervention on the same target overlaps it, and the coach's review does not call it `confounded`;
4. the same coaches observed before and after, as the approved bar asks (`pilot/learningPolicyApprovedV1.ts:69`).

An episode that fails one of these is listed with the reason and used for nothing else.

### 4.2 Three costs, never one

| Shown as | Cost from | Quality |
|---|---|---|
| Change per **session** | Delivered sessions in the execution's recorded exposure | Best available; the cost used for ordering |
| Change per **minute** | Recorded minutes. The planned minutes of a drill are shown as "planned" and are not used | Often missing. A template step at `conditioned` contact or above may hold no minutes at all (`infra/pilot_slice_postgres_workout_templates_v2_migration.sql:96-99`), so it reads "not known", not zero |
| Change per **unit of load** | Session effort x minutes [U1] over the episode's days, only when every week is `logged` or `rest_marked` (`pilot/weeklySessionLoad.ts:158`) | Weakest. It is the load of everything the athlete did, not of the drill. Staff-only, shown as background, never a target, never used for ordering |

**The ratio problem.** Dividing change by cost is fair only if change grows in a straight line from zero cost [U6]. Practice often gives large early gains and smaller later ones. A short episode would then look "efficient" only because it was short. So:

- the app orders by **expected change over the same number of sessions**, and compares two options only when their delivered sessions are close enough to compare;
- the three rates are shown beside the order, each with its range, and do not decide it.

### 4.3 How sure the app is

Each episode gives a change in the better direction, with an error that allows for few readings and for readings that resemble their neighbours. An option's estimate combines its episodes and is pulled toward "no change" when evidence is thin (partial pooling [U4]). That guards against one lucky episode going to the top; rankings from small samples need their uncertainty shown [U3].

The calculation is closed-form arithmetic on this athlete's readings. No language model takes part, and no record leaves the server for it.

### 4.4 When it abstains

| Case | What the coach sees |
|---|---|
| Fewer than two options with a usable episode on this target | "Not enough evidence to order these." Options listed by name |
| Two or more, but no pair is separated clearly enough | "No clear difference between these for this athlete." |
| Some pairs separated | Groups, not ranks: "Better supported for this athlete", then "No clear difference" |
| Delivered sessions too different to compare | "Tried for very different amounts of work, so not compared." |
| An option never tried by this athlete | Its own group, "Not tried yet", beside the others and not below them |
| An option whose target cannot be measured | "Not measured by the app", beside the others |
| A limit missing, a hold active, or a read failed | Section 6 |

## 5. The recommender

**When.** A coach opens a confirmed gap, or a target showing "ready to try the next step", and presses "Show options". Nothing is drafted by itself.

**1. Gather options.** Options come from the gym's own library and records:

| | From a gap, or "not moving" | From "ready to try the next step" |
|---|---|---|
| Drills | Active drills whose library entry has the target's skill code (`drill_library.skill_id` and `behaviour_keys.skill_id` use the same skill graph), and their coach-set easier links | A drill that names the current one as its easier option (the link read the other way: INFERRED that this means harder, so it is worded "the current drill is recorded as an easier option for this one"); the next demand level, A to B to C |
| Workouts | Active templates with an item on such a drill | The same, at the next level |
| Nutrition | A target **the coach has already set** that the log shows is not being met. No number is suggested (Question 2) | None |

A drill with no skill code cannot be matched. The screen says how many were left out for that reason and links to the full list.

**2. Apply limits** (section 6).

**3. Order**, or abstain (section 4.4), inside one target and one kind. Drills, workouts and nutrition are three lists and are never ordered against each other. This athlete's own episodes are the only evidence in Option A.

**4. Show why.** Each option shows the episodes behind it: dates, sessions, readings before and after, the range, and "in practice only" where it applies. The words "worked", "best", "proved" and "failed" are not used (`docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md`, section 4.5).

**5. The coach decides.** The coach can take an option, take none, or use the full list, which is unchanged. Choosing something else needs no reason.

**What the app says is fixed text.** The first build uses no generated wording. If a later slice adds an AI-written sentence, it goes through the existing draft path and its checks (`pilot/shadowCoachRecommendation.ts:464-471`).

**Two ways this could go wrong, and the guard:**

- *It rewards what is easy to measure.* Energy is asked daily; ring craft is not. Guards: order only inside one target; unmeasured options stay visible and level; a practice-only gain never outranks one that held elsewhere; the simulation includes cases where the unmeasured option is truly better.
- *It locks onto the first thing that seemed to help.* Guards: "Not tried yet" sits beside the ordered group, and the estimate is pulled toward no change. The app does not assign options at random to learn faster (Option C, not recommended).

## 6. Limits as data

Limits apply **before** ordering, to every option, for every athlete. Being left out means the app does not draft it. A coach can still assign it by hand as today, because holds and caps warn and do not block (OD-2026-10-06-024; `pilot/athleteContactCaps.ts:26-28`).

| Limit | Read from | How an option is checked |
|---|---|---|
| Contact stage | `highest_allowed_stage` (`pilot/athleteContactCaps.ts:44-47, :79-82`) | The option's contact level must not be above it. For a drill, the level of the chosen A, B or C version is used |
| Hard or open sessions in 7 days | `max_hard_open_sessions_per_7_days`, and the count (`pilot/sparringExposure.ts:639`) | An option at open sparring is left out when it would pass the cap. No total is shown |
| Heat minutes per session | `pilot/athleteMinorLimits.ts:50` | **No drill or template stores heat exposure** (searched both migrations). So it is unknown, never zero: the draft shows the limit, and the coach confirms the option fits before accepting |
| Supervision | The coach's own words (`pilot/athleteMinorLimits.ts:52`) | Text cannot be compared by code. It is shown word for word, and the coach confirms |
| Weight-cut percent of body weight | `pilot/athleteMinorLimits.ts:51` | No option here lowers body weight, for any athlete. The limit is still asked for |
| Training hold | `pilot/trainingHolds.ts:48` | `all_training`: nothing is drafted. `contact_only`: options with contact are left out. `conditioning_only`: conditioning options are left out |
| Medical restriction | `pilot/medicalRestrictions.ts:926-934` | Sparring-level drills are left out; assigning one is already refused |

**Missing means ask.**

- For a minor, or an athlete with no date of birth, all four coach-set limits must be set before anything is drafted. This is the rule SHADOW's text draft already uses (`limitsStopReason`, `pilot/shadowCoachRecommendation.ts:552-561`), so it is reused, not copied. The screen names what is missing and links to where a coach sets it.
- For an adult, a limit that is set applies. One that is not set stops nothing.
- A limit that cannot be read stops the draft and says so. It is never read as "none".
- Limits are read again when the coach accepts. If one changed, the draft is out of date and must be asked for again.

Options left out are counted with their reason: "2 left out: above the contact cap". Limits are not shown to families; nobody has decided that (`pilot/athleteMinorLimits.ts:44-46`).

## 7. The loop

An accepted option becomes an intervention, and the machinery that exists judges it.

`target → options drafted → coach accepts → decision → execution → readings → verdict → episode → next draft`

| Step | Reused as it is | New |
|---|---|---|
| Target | `pilot.progression_gaps`; `pilot.behaviour_keys` | The coach's choice of target |
| Draft shown | | **Table `improvement_drafts`**, append-only: options in the order shown, groups, reasons, options left out, ids of the limits applied, algorithm version, time |
| Accept | `pilot.shadow_recommendations`, `decideOnRecommendation` (`pilot/shadowRecommendations.ts:176`); `pilot.shadow_decisions`, `recordDecision` (`pilot/shadowDecisions.ts:43`) | One transaction that writes both and links the draft |
| Plan | `pilot.intervention_protocols`, with `behaviour_key` | Filled from the option, for this athlete only. The coach edits the problem, hypothesis and expected outcome before saving; the table requires all three |
| Delivery | `startExecution` (`pilot/interventionExecutions.ts:284`), with decision, trained setting and start time (#3072); `delivered_on` for a rule gap (`pilot/gapStartDay.ts`) | **Which option it was:** kind, lineage id, version and demand level on the execution |
| Readings | Check-ins; behaviour reports; attempts, by drill once #3084 has a writer | None |
| Verdict on a gap | `assessGapOutcome` and the v2 bar, inside its ratified scope only (`OD:825`) | None |
| Verdict on a lesson | The converter, evaluator, holds and labels of queue items 8 to 12; the pattern snapshot rule of #3090 | None. While lessons are held, no lesson claim is made |
| Learning | Episodes are computed on read (section 4.1) | **The estimate**, as a pure module |
| Coach's review | `pilot.intervention_outcome_reviews` | None. `confounded` removes the episode. "Improved" is shown as the coach's judgment and does not enter the estimate |

**Bars.** Reused with no change: 5 before and 5 after, ruling C, and the gap-outcome bar with its scope. The gap bar is never applied to another measure (`OD:825, :835`). The new estimate needs its own approved set, kept separate and put in force the same way: frozen in code, then ratified by an organization admin.

**Deletion.** Both new places name an athlete. The slice that adds each one also adds it to the deletion job and to the privacy list (`pilot/privacyTiers.ts`).

## 8. Simulation first

Nothing in section 3.2 or 4 gets a number, and no order is shown, until this has run and two AI reviewers have approved the values (D2). The plan follows items 8a and 8b (`research/sim/results/item8b/PREREGISTRATION_8b.md`) and lays out aims, data, targets, methods and measures in the ADEMP form [U10]. Its rules are committed before any run [U11].

**Synthetic data only.** Seeds, exploration and hold-out splits, and the "hold-out runs once" rule are item 8's.

**Aim.** Does a coach with this draft get more true improvement per session than the same coach without it, and does the draft stay quiet when it should?

**Made-up athletes.** Each has a few options with true effects on a target, some also on a second setting. The generators of item 8 and of #3091 supply the readings. These vary:

| Varied | Why |
|---|---|
| No option differs from another | Any order is a false order |
| One is better, slightly or clearly | Can it be found? |
| Gain levels off with sessions | Tests the ratio problem |
| Fast gain in practice, none elsewhere | Must not be favoured |
| The best option cannot be measured | Must not be pushed down |
| Targets picked at a low point; coaches save one drill for bad weeks | Regression to the mean, and picks tied to need |
| Steady growth or maturing | Gains with no cause in training |
| Readings that resemble their neighbours; skipped check-ins on tired days; a change of coach | Real records are like this |
| Few or many episodes, short or long histories | Most athletes will be thin |
| A coach asks after every session | Repeated looks raise false orders |
| Limits missing or changed midway | Section 6 |

**Compared.** (a) the coach's usual pick; (b) random; (c) usual pick plus this draft, where the coach's own pick stands whenever the draft abstains; (d) the same with a plain average in place of the pulled-in estimate; (e) ordering by change divided by sessions; (f) an all-knowing pick, as the ceiling. "Coach's usual pick" is a made-up coach who favours familiar drills and knows the true effects imperfectly. **How good that coach is runs from guessing to nearly all-knowing, and results are reported at every level.**

**Measures and how it can fail.** The pre-registration fixes the numbers. This design fixes what must be true:

| # | Must hold | It fails if |
|---|---|---|
| 1 | False orders stay under the fixed rate in **every** no-difference case, repeated looks included | One case goes over |
| 2 | (c) beats (a) and (b) on true improvement per session, in the hold-out, with its whole range above zero | It wins only against a guessing coach, or only on the exploration set |
| 3 | (c) is not worse than (a) beyond a fixed margin at any coach level | Following the draft harms a good coach's athletes |
| 4 | It abstains in the thin and no-difference cases, and the share of cases where it speaks is reported | It speaks on thin evidence. An app that never speaks passes 1, 3 and 4 and fails 2 |
| 5 | The uncertainty ranges contain the truth as often as they claim | They are too narrow |
| 6 | Practice-only gains and unmeasured options are treated as section 5 says | A practice-only option is put first more often than the fixed rate |
| 7 | No option above a set limit is ever drafted, and none for a minor with a limit missing | A single case |

**If no setting passes, the result is "none supportable"**, as in item 8b's rule. Then the unordered list and the improvement facts stay, and no order ships. There is no second hold-out.

**Values it would choose** (none is proposed here): how clearly two options must differ; how strongly thin evidence is pulled toward no change; the allowance for neighbouring readings; how close delivered sessions must be; how many episodes are needed; how old an episode may be; which form of the estimate to use.

**One value it cannot choose:** the smallest change that matters. A simulation shows what can be detected, not what is worth having. That needs a source or a reliability study for each measure, then two reviewers. Until then "not moving" stays off.

**What it will not show.** Real gyms may differ from made-up ones. The stored drafts allow a later check on real picks, as item 8b's record asks (`OD:829`).

## 9. Options

| | **A. Own record, abstains (recommended)** | **B. A, plus similar athletes** | **C. Learn by trying** | **D. Facts only** |
|---|---|---|---|---|
| What | Orders options from this athlete's own episodes, and only when the evidence supports it | Thin records borrow from athletes judged similar | The app deliberately varies suggestions to learn which works fastest | Shows improvement and cost; never orders |
| For | Uses no other child's record; each order can be checked by hand; safe when wrong, because it goes quiet | Speaks sooner; helps new athletes | Learns fastest; breaks the link between need and pick | Smallest; no simulation needed |
| Against | Quiet for most athletes for months | Needs Question 1. Athletes the app calls similar may not be. A small gym has few to borrow from, and one child could be recognised | Experiments on children for the app's benefit; takes the choice from the coach | Does not answer the owner's request for the most efficient step |
| Rulings | None in the way | OD-2026-11-11-002 bears on it; "athlete-specific learning must never auto-generalize" (`infra/pilot_slice_postgres_intervention_protocols_migration.sql:23-24`) | "Coaches decide" | None in the way |

**A is recommended, with D as its first stage.** D ships while the simulation runs. If the simulation fails, D is what remains, and it is still honest and useful. B is an added source of evidence, not a different build, so nothing in A is thrown away if the owner picks it later. C is not recommended and is not asked about.

## 10. Build slices

About 400 changed lines each, outside tests. By the GO, they queue after the GPU-test items (queue 15 to 18 and 20) unless the owner moves them.

| # | Slice | Depends on (queue number) | Migration |
|---|---|---|---|
| 1 | Simulation: pre-registration and synthetic athletes, merged before any run | #3091 (6), #3092 (16) | No |
| 2 | Simulation: runner, selection rule, hold-out, report | 1 | No |
| 3 | The improvement signal, a pure module: kinds, the four answers, reasons. "Not moving" off | #3085 (5) | No |
| 4 | Staff-only read, and "What has moved" on the gap card | 3; #3089 (3); gap read merge (19) | No |
| 5 | Record which option an execution was, from the live console and The Work | #3072 (4, merged); after #3090 (7), which reads the same table | Yes |
| 6 | The limits filter, a pure module with its loader, reusing `limitsStopReason` | None | No |
| 7 | Options and costs, pure: gather, filter, episodes, three rates, always unordered | 3, 5, 6; #3084 for attempts by drill | No |
| 8 | `improvement_drafts` and the accept step | 5, 7 | Yes |
| 9 | The options screen, unordered (Option D complete) | 4, 8 | No |
| 10 | The estimate and its approved set in code; the ratify card; order switched on | 2 passed and approved; 9 | Perhaps: the bars table must admit a new kind |
| 11 | Lesson labels as supported improvement | Lesson path (8 to 12); #3088 (1), #2993 (2) for the ladder read | No |
| 12 | Nutrition pointer or numbers | Question 2 | Depends on the answer |
| 13 | Similar athletes, with a simulation of its own | Question 1; 10 | Depends on the answer |

Slices 1 to 3 and 6 touch no screen and no database, so they can run beside other lanes. Pose links (#3086, #3094) need nothing from here: a pose reading reaches this design only as a coach's confirmed report.

## 11. Questions, calls and sources

### 11.1 Questions for the owner

**QUESTION FOR Jason 1: may SHADOW use other athletes' records to suggest a next step for one athlete?**

Official form. When an athlete's own record is too thin, a calculation could borrow from similar athletes in the same gym. OD-2026-11-11-002 says athlete-facing views show "their OWN record (never cross-athlete comparison)". It does not say whether a staff-only calculation may use other athletes, many of them minors.

- **A (recommended): no. Own record only.** The app says "not enough evidence" more often. No child's results affect another child's page.
- **B: yes, staff-only, as gym totals.** *May use:* the same target, the same demand level and contact level, training experience in broad bands, and results with no name or id, shown only when enough athletes are behind them that none can be picked out. *May not use:* name, sex, exact age, body weight, anything medical, pain or check-in answers, attendance, behaviour or discipline notes, family details, coach notes, video or pose data. The page would say "from other athletes in this gym" and never who. Athletes and parents would see none of it.
- **C: as B, adults only**, both as the source and as the person helped.

Plain English. If we don't know yet what helps one kid, should the app look at what helped other kids like them? The recommendation is no for now: use only that kid's own history, and let the coach fill the gap.

Checked, not answered in: `OWNER_DECISIONS.md` ("similar athlete", "cross-athlete", "other athletes", "compare", "ranking", "peer"), the fourteen engine proposals (021 rules out comparison; its thresholds and questions are not ruled), `docs/research/`, `W4_SIZING.md`, comment 8107008694.

**QUESTION FOR Jason 2: may SHADOW suggest a nutrition number for a coach to approve?**

Official form. OD-2026-12-19-001 builds coach-set targets into the app. OD-2026-12-16-005 lists "any AI-written nutrition advice" as not ruled. The work item asks for the next nutrition target to be ranked.

- **A (recommended): no numbers.** The app points to a target the coach already set that is not being met. The coach decides whether to change it.
- **B: a drafted number, adults only**, from a published equation with its source shown. The coach edits and saves it. Under-18s stay as in A.
- **C: nothing on nutrition** in this feature.

Plain English. When food looks like the thing holding someone back, should the app say "the protein goal you set isn't being hit" (A), suggest a new number for adults (B), or stay out of it (C)?

Weight cuts for under-18s are not part of this question. They wait on NUTRI-2 Question 3, and alerts to parents wait on Question 4 (`OD:1022-1024`). Nothing here assumes either answer.

Checked, not answered in: `OWNER_DECISIONS.md` ("nutrition", "AI-written", "target", "meal plan"), `NUTRI2_PLAN.md` sections 2.1 and 6, comment 8107008694.

### 11.2 Algorithm-design calls

Made under OD-2026-12-11-005 and OD-2026-12-20-003: a call stands when two AI reviewers agree.

| # | Call | Options (picked first) | Reviewers |
|---|---|---|---|
| 1 | What orders options | Separate estimate with uncertainty / ruling C's verdict / coach's review | Pending |
| 2 | Cost used for ordering | Same number of sessions / change divided by sessions / minutes or load | Pending |
| 3 | How a tier is read | Only with a stored direction / assume a fault | Pending |
| 4 | "Not moving" | Evidence that change is small, off until that size is set / same as "no improvement shown" | Pending |
| 5 | Missing limit for a minor | Any of the four missing stops the draft / only the limits an option touches | Pending |
| 6 | Untried and unmeasured options | Beside the ordered group / below it / hidden | Pending |
| 7 | A step up in contact | Never drafted from the ready signal / drafted within the cap | Pending |
| 8 | If the simulation fails | Ship facts only / loosen the rule | Pending |

### 11.3 Outside sources to check: all UNVERIFIED

No page below was opened. The identifiers come from search-result text gathered by the relay session on 2026-12-26, which may be cut or paraphrased. The last column says what to look for, and what the search text did **not** show.

| Mark | Source and page to open | Claim here | Check |
|---|---|---|---|
| U1 | Foster et al. 2001, J Strength Cond Res 15(1):109-115. https://pubmed.ncbi.nlm.nih.gov/11708692/ | Session effort x minutes is a measure of load | The scale used was not shown. Any youth or boxing limits |
| U2 | Soligard et al. 2016, IOC statement on load, https://doi.org/10.1136/bjsports-2016-096581; Impellizzeri et al. 2020, https://doi.org/10.1123/ijspp.2019-0864; Lolli et al., https://doi.org/10.1136/bjsports-2017-098110 | The load ratio is contested, so none is used here | No number was confirmed, and none is used |
| U3 | Goldstein and Spiegelhalter 1996, J R Stat Soc A 159(3), from p. 385. https://doi.org/10.2307/2983325 | Rankings need their uncertainty shown | That small samples are the cause was not shown |
| U4 | Stan case study on partial pooling, on mc-stan.org (exact address not seen) | Thin records should be pulled toward a common value | Not shown in the search text |
| U5 | Barnett, van der Pols and Dobson 2005, https://doi.org/10.1093/ije/dyh299 (a 2015 correction fixes one formula) | A group picked for low scores tends to improve untreated | The wording about a selected group was not shown |
| U6 | Curran-Everett 2013, https://doi.org/10.1152/advan.00053.2013 | A ratio is fair only for a straight line through zero | Close match in the search text |
| U7 | Weir 2005, https://doi.org/10.1519/15184.1 | One retest change must exceed test error | The formula was not seen |
| U8 | Guadagnoli and Lee 2004, https://doi.org/10.3200/JMBR.36.2.212-224 | Useful difficulty depends on skill, which supports a "next step" signal | It is a framework; a review notes little applied testing |
| U9 | Soderstrom and Bjork 2015, https://doi.org/10.1177/1745691615569000 | Practice gains may not last or transfer | The words on retention and transfer were not seen |
| U10 | Morris, White and Crowther 2019, https://doi.org/10.1002/sim.8086 | The ADEMP plan for simulations | That it asks for a plan fixed in advance was not shown |
| U11 | Siepe et al. 2024, https://doi.org/10.1037/met0000695 | Simulations can be pre-registered, with a template | "Can", not "should" |
| U12 | What Works Clearinghouse Handbook v5.0 (WWC 2022008REV), chapter VI, on ies.ed.gov; a copy is at https://memphis.edu/crep/pdfs/resources/wwc-handbook-ver5_0-0-508_1.pdf | Points per phase for single-case designs. This design reuses the approved 5 and 5 and adds nothing | Search text conflicts between five and six per phase |
| U13 | Philippaerts et al. 2006, https://doi.org/10.1080/02640410500189371 | Test results change around the growth spurt | 33 trained young footballers. It does not show gains without training |
| U14 | Bergeron et al. 2015, IOC statement on youth athletic development, https://doi.org/10.1136/bjsports-2015-094962 | Development differs by child, which supports own record first | Its advice on load was not shown |
| U15 | UK ICO Age appropriate design code, standards 8 and 12, on ico.org.uk; UNICEF policy guidance on AI for children (2021; a 2025 version is reported) | Care in using children's data to build profiles, for Question 1 | Nothing on comparing children with each other was shown |
| U16 | AAP and Canadian Paediatric Society 2011, boxing participation by children and adolescents, https://pubmed.ncbi.nlm.nih.gov/21873697/ | No claim here rests on it. Search text says both bodies oppose boxing as a sport for children. Listed so the reviewers can read it | Whether it separates non-contact training, and whether it still stands |

U2, U8, U12 and U14 support choices described above without a mark in the text.

### 11.4 Not done here

No code, table, screen or number. No youth weight cut, parent alert, family view, contact clearance or medical use. No deployed system was checked: whether any gym has a behaviour name, a ratified bar or enough readings is UNKNOWN.
