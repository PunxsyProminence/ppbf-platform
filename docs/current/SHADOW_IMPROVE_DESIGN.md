# SHADOW: from "find the problem" to "find the most efficient next step" (design only)

**Status: DESIGN. No code, no migration, no number set, nothing in force.** Work item ALGO-IMPROVE-DESIGN (issue #3005, comment 8101310934; GO 8107008694). Read at main `8c6ac2a17de9893e5b774dfec378f971bf06d4a6`; every cited line reads the same at `b3fbd37` (2026-12-27). **Changed on 2026-12-28** after the owner answered section 11.1 (owner's words: #3005 comment 8146110924; App Overwatch's reading and GO: 8146583711). `OD:` line numbers are still those of `b3fbd37`; the entry ids are the lasting reference.

The owner, 2026-12-26, as quoted in the work item: *"ok we are not just looking for problems and gaps in training we are also looking for efficient improvment in the athlete"*.

**Labels.** OBSERVED: read in the code, with file and line. INFERRED: reasoned from that. UNVERIFIED: not checked. Section 2's rows are OBSERVED unless marked. An outside claim carries a mark like [U3], which points to section 11.3. **No outside source was opened for this document**, because the session's network refuses them, so every [U] claim is UNVERIFIED. A mark like [O1] is a source App Overwatch opened, not this lane.

**Paths.** `pilot/` is `apps/web/src/server/pilot/`, `infra/` is `infra/azure/`, `OD` is `docs/current/OWNER_DECISIONS.md`.

## 1. The answer in one page

**Build Option A first, then add the gym's starting point (Option B).** For one athlete and one target, the app shows the readings before and after a piece of work, and what the work cost in sessions, minutes and load. When a coach asks, it lists the next options, with each limit named. It puts options in order only when this athlete's own record supports an order. The coach picks, and the pick becomes an intervention the app can learn from.

What a reader should know first:

1. **An order will be rare.** Comparing two options needs at least 20 separate readings on one target, and five of them must fall between accepting an option and starting it, **for each option** (section 4.4). Work that starts at the next session, as most likely does (INFERRED), gives no usable episode, and a drill picked outside the options screen almost never does. For many athletes the unordered list is all they will ever see. It is useful on its own, and it ships first.
2. **No target closes the whole loop today** (section 7.1). The one gap the app can judge is about energy, and no drill is matched to energy. Behaviours have drills, but their verdict is on hold. The loop first closes for behaviours, after the lesson path (queue 8 to 12) and after more drills carry a skill code.
3. **Only ruling C can say an improvement is supported.** Ordering needs something finer: in simulation ruling C finds about 7.9% of real one-SD improvements (`OD:827`). So ordering uses a separate comparison, which never claims that anything worked.
4. **Until the simulation passes, coaches see raw facts only:** readings, dates and counts. No change figure, no ranges, no "higher" or "lower" about readings, no next-step prompt, no order (section 8). The one exception is the starting point, after its own simulation passes (section 8.1). Pattern tiers rest on their own ratified bar and are not held back.
5. **Two gaps in today's records block learning about drills.** Nothing records which drill or workout an intervention was: the table has no such column (`infra/pilot_slice_postgres_intervention_executions_migration.sql:42-76`), and only 91 of the 768 drills in the seed file have a skill code (`apps/web/seed-data/drill-library/seed_drill_library.csv`).
6. **"Stalled" is not delivered.** The work item asks for it. Saying it needs the smallest change that matters for each measure, and no source supplies one yet (section 3.2, answer 2).
7. **A thin record gets a starting point from the gym** (section 4.6). It is a staff-only total with 10 or more other athletes behind it, and the athlete's own record then adjusts it. It covers coach-observed behaviours only, not energy. In a small gym it will often be missing.

The owner has answered the three questions (section 11.1): yes to other athletes' records as a starting point behind the screen; a drafted nutrition number at every age, on published sources; and yes to saying which work was followed by the larger change. App Overwatch applied that as option A: never that it was the cause.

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
| Nothing measures or ranks what made an athlete improve fastest | No code was found that does (searched `pilot/` by name). The nearest screen shows two versions of a protocol with their runs and results side by side, and ranks nothing (`apps/web/components/InterventionComparePanel.tsx`) |
| Minors' limits include contact (`athleteMinorLimits.ts`) | **Different.** That file holds heat minutes, weight-cut percent and supervision (`pilot/athleteMinorLimits.ts:49-53`). Contact is in `pilot.athlete_contact_caps` (`pilot/athleteMinorLimits.ts:19-21`) |

### 2.2 Facts that shape the design

- **A higher tier is not always better.** Improvement is read as a recorded "not shown" (`pilot/patterns/lessons.ts:246-253`), because every behaviour was taken to be a fault. For a fault, reaching `established` means the fault is better proven. #3085 adds a direction: `decrease`, `increase` or not said. Its PR b lets staff set one; until then every behaviour reads "not known". #3085 also says the lesson engine misreads an `increase` behaviour and must refuse one until that is fixed.
- **A closed gap is a status change.** `moveProgressionGap` sets `completed` on a coach's word (`pilot/progression.ts:970-1030`). It reads no measurement.
- **Only one kind of gap can be judged:** Rule 7, raised on energy (`pilot/gapOutcome.ts:105-122`). "No improvement shown" is never failure (`pilot/gapOutcome.ts:48-53`).
- **The lesson path is held** (D2 and D5, `OD:943, :946`). The three lesson labels are D3's (`OD:944`), and no lesson is judged today.
- **Test-day numbers carry no error size.** `minimal_detectable_change` is empty until a reliability study supplies it (`infra/pilot_slice_postgres_assessment_protocols_migration.sql:53`), and the code claims no smallest real change (`pilot/assessmentResults.ts:36-38`).
- **Minutes of drill work are planned, not measured** (`pilot/athleteDrillExposure.ts:12-16`). Session minutes and effort are the athlete's own report (`pilot/weeklySessionLoad.ts:42-45`).
- **Exposure is "never a dose scalar"** (`infra/pilot_slice_postgres_intervention_protocols_migration.sql:11-15`). It is recorded by dimension: sessions, rounds, minutes, repetitions and four more (`pilot/interventionProtocols.ts:18-21`).
- **Harder is not better by itself.** The scaling manual in the drill library says: "Harder is only better if the target behavior still appears" (`infra/pilot_slice_postgres_drill_library_v3_migration.sql:49-51`).
- **Some drill text is unreviewed.** In the seed file, 786 of 2,304 demand-level rows are marked `scaffold_needs_coach_review` and 228 `literature_grounded_draft` (`apps/web/seed-data/drill-library/seed_drill_scale_levels.csv`).

**Approved proposal 021 (Adaptation Engine).** The owner approved the fourteen engine proposals as proposals; thresholds inside them are not ruled (`OD:11960, :11974, :11979`). This design keeps two of 021's boundaries: no fitness-fatigue model and no single "adaptation score" (`docs/capabilities/proposals/engine-unlock/021-adaptation-engine.md:19, :25`). It goes past two others, by the owner's answers of 2026-12-28. The comparison in section 4 is an inference, where 021 allowed only simple arithmetic. The starting point in section 4.6 pools athletes, for staff only, where 021 kept a coach's view to one athlete. 021 and 017 carry matching notes, and no athlete or parent ever sees another athlete's results (`docs/capabilities/proposals/engine-unlock/021-adaptation-engine.md:77`).

### 2.3 Rulings this design rests on

| Ruling | Words relied on | What it means here |
|---|---|---|
| OD-2026-09-21-001 (`OD:20250-20255`) | "The AI teaches and drafts; coaches decide. The in-app AI never diagnoses." "If a limit is missing, the AI asks for it. It does not fill in a default." | Drafts only; a missing limit asks |
| OD-2026-10-10-004, ruling 2 (`OD:11698`) | Past a coach-set limit, SHADOW "names the limit the request passes and leaves the decision with the coach; it does not refuse" | An option past a limit is taken out of the ordering, listed by name with its limit, and still open to the coach (section 6) |
| OD-2026-10-06-024 and OD-2026-11-29-001 (`OD:3700`) | Holds are "Warn only, both places", a medical reason included | A hold is shown as a warning. It removes no option |
| OD-2026-11-10-002 (`OD:8287`), narrowed by OD-2026-11-15-007 (`OD:7723`) | A USA Boxing restriction refuses entries at the two sparring levels; work below them saves with a note | Applied at the option's effective contact level (sections 6 and 7.2). No new gate |
| OD-2026-10-10-005, ruling 3 (`OD:11667`) | No safety gates, flags or warnings added on an AI's own judgment | No new gate is invented here |
| OD-2026-12-20-001 (`OD:988-998`) | "worked" only when both tests agree; if either abstains, the verdict abstains | The only route to a claim; section 3.3 |
| OD-2026-12-20-004, D2 to D5 (`OD:943-946`) | The verdict's NAP and trend values come "only from a simulation"; existing labels and ids are reused | Sections 7 and 8. The work item extends "no value without a simulation" to this whole design |
| OD-2026-12-20-003 (`OD:966-968`) | "A decision two AI reviewers agree on is made"; "no invented numbers" | Section 11.2 |
| OD-2026-10-17-022, item 2 (`OD:10359`) | Lessons and patterns "are seen by staff only, for now" | Everything here is staff-only, with one exception: an athlete's own card shows the chosen level, A, B or C, and a linked parent who can read that assignment sees it too (`apps/web/app/api/pilot/progression/assignments/route.ts:52`; section 7.2). App Overwatch accepted this (comment 8110821920): parents already see the athlete version of drills (OD-2026-10-08-008, D9, `OD:12013`), and the guardian link goes dormant at 18 (OD-2026-10-07-008, `OD:12289`) |
| OD-2026-10-17-024 (`OD:10309-10310`) | ChatGPT "does F2, the SHADOW recommendations"; a recommendation is "coach-requested"; "An automatic trigger is not ruled" | Options are drafted only when a coach asks. The F2 text draft and its contract are not changed. App Overwatch's GO covers this design, and its ChatGPT review is where F2's owner sees it |
| OD-2026-11-21-004, F2REC-Q2 (`OD:5145`) | "Optional one-tap reason; accept/reject feeds pattern learning" | The optional reason is offered (section 7.2). How accept or reject feeds patterns stays with F2's owner |
| Owner's answers to NUTRI-2 Questions 1 to 4 (App Overwatch, #3005 comment 8108870461, 2026-12-27; the `OWNER_DECISIONS.md` entry is still to come) | Question 3: "B: Like adults", with the youth margins of NUTRI2_PLAN section 2.1 and the coach-set limits, a missing limit asking. Question 4: "B: No, entries only". Questions 1 (dose) and 2 (sleep) do not touch this design | Under-18s get the same nutrition pointer as adults (section 5). Nothing about nutrition here reaches a parent |
| OD-2026-10-17-018 | No weekly contact number | Contact is never load, and never a cost |
| OD-2026-11-17-004, extended to Rule 7 by OD-2026-11-18-004 (`OD:6598`) | No load ratio for under-18s and their parents | No ratio of load to a usual week is made here, for anyone |
| OD-2026-11-11-002 (`OD:8181-8188`) | "richer views of their OWN record (never cross-athlete comparison)" | The owner's intent, 2026-12-28: the athlete never sees other people's records, and SHADOW may use what it needs behind the screen. Section 4.6 is staff-only |
| Owner's answers to section 11.1 (#3005 comment 8146110924; applied in 8146583711). OWNER_DECISIONS entry owed | Question 1: B, as a starting point. Question 2: B2, after the published research. Question 3: A, yes | Sections 4.6, 5 and 11.1. Every limit of B stands |

SIA-14 (App Overwatch, comment 8036829339): "two tracks, by design". This design does not need check-ins to feed patterns. It shows the two tracks side by side and never mixes them, so there is no question to ask.

## 3. Improvement as its own signal

### 3.1 What counts

Each kind is shown under its own name. They are never added into one score.

| Kind | Source | What it can say | What it cannot say |
|---|---|---|---|
| **Supported improvement** | Ruling C on a gap (`pilot/gapOutcome.ts:214`), later a lesson label | "Both checks met their bar" | What caused it, or that it will last |
| **Readings before and after** | The same readings, listed | The numbers and dates | Anything more, until section 8 passes |
| **Tier change, with the behaviour's direction** | Tier with stored direction, as four moves between two dated saves: a tier reached or lost, on the wanted side (for `increase` a tier reached, for `decrease` a tier lost) or the other. For `decrease`, only a loss marked `latest_chances_misses` counts as one the misses caused | The tier and its stored standing, with the saves' dates (the ladder stores no counts): "Established, in the save with evidence to 3 May", or "Established no longer met in the save with evidence to 8 May: its one shortfall is `lapsed`, a new report came in, and nothing else in the two saves could explain it, so the latest chances were misses" (invented dates) | "Better", from two misses alone. Anything, with no direction stored. A tier is also lost when evidence gets old or a coach pair stops counting; neither is improvement |
| **Seen in another setting** | A reading in a setting other than the one trained: the report's setting against the execution's `trained_task_context_key` | "Also seen in …, on this date" (or "Also absent in …" for `decrease`), only when all four hold: both settings are known and differ; the reading is on the second to the sixth gym day after the last delivered session; the behaviour has a stored direction; and the reading shows the wanted side of it (the behaviour shown for `increase`, a chance without it for `decrease`). The days follow the approved lesson bar's later check, 24 hours to 7 days (`pilot/learningPolicyApprovedV1.ts:70`); sessions are stored by day, so the next day may be too soon and the seventh too late | Anything else is "not known", and counts as "settings not known" in section 5's guard. One such reading is not a lesson: transfer and retention are judged by the lesson path (`pilot/patterns/lessons.ts:9-16`) |
| **Test-day change** | `pilot.assessments` (`pilot/assessmentResults.ts:610`) | "Jump went from X to Y on these dates" | That it is bigger than test error [U7], or came from training rather than growth [U13]. Height is shown beside it |
| **Load, and check-in flags** | Weekly load and coverage, and wellness declines (`pilot/weeklySessionLoad.ts:243`; `pilot/wellnessTrend.ts:123`) | "Load rose; no decline was flagged in energy or soreness" | That readiness held, or that the athlete is fit for more. A slide smaller than the flag's size is missed |
| **Coach's judgment** | Gap marked done, objective met, skill rating, outcome review | "The coach judged this met" | It is not a measurement, and is labelled as the coach's |

**Practising well is not the same as learning.** Fast gains in practice can fail to last or to transfer [U9], and the code already says so (`pilot/patterns/lessons.ts:9-16`; `pilot/falseProgress.ts:4-10`). A change seen only where it was trained is marked "in practice only".

### 3.2 The answers for a target

A target is one behaviour with a direction, or one repeated measure. A rule gap does not name a behaviour, so the coach picks the target when asking.

Exactly one answer is given. The first line that fits wins.

| # | Answer | Fits when |
|---|---|---|
| 1 | **Not known**, with the reason | Any input is missing, unreadable or too old; the episode is unusable (section 4.1); ruling C has no approved bar for the episode, or abstains on it (section 3.3) |
| 2 | **Little change** | The whole range is smaller, in both directions, than the smallest change that matters |
| 3 | **Readings after were lower** | The whole range is on the worse side of zero |
| 4 | **Readings after were higher** | The whole range is on the better side of zero |
| 5 | **Not known: could be either way** | Anything else |

- Answers 2 to 5 are off until section 8's row for them passes. Answer 2 also needs the smallest change that matters, which no simulation can supply.
- "Higher" and "lower" are turned round for a behaviour that is better when it shows less, so the words always say which way is better.
- **"Little change" is not "no improvement shown".** Ruling C misses most real gains at these counts, so its negative answer cannot mean stalled.
- "Readings after were lower" would sit near the gap card, whose own copy never says an athlete got worse. This line reports readings and stays inside that rule: it does not say the athlete got worse.

**The next-step prompt** is a separate line: "Also seen where it was not trained. The next step may be worth a look." For a behaviour that is better when it shows less, it begins "Also absent where it was not trained." It needs all of these:

- answer 4; or, for an `increase` behaviour, a current `established` tier. A tier lost through misses is not enough, because the approved bar drops it after two (`pilot/learningPolicyApprovedV1.ts:58`);
- "Seen in another setting", as defined in 3.1. How many such readings are needed is a value for section 8. Energy has no setting, so the prompt never appears for it;
- no flagged decline in energy or soreness, with enough recent answers to know;
- for a minor, no missing limit, because without them the options behind the prompt cannot be listed.

An active hold or medical restriction does not remove the prompt. Its warning stands above the prompt. For a training hold, the owner ruled that the app warns and blocks nothing (`OD:3700`). For a medical restriction, only the two sparring levels are refused, and work below them saves with a note (OD-2026-11-15-007, `OD:7723`). An episode also shows any hold or restriction that overlapped it, and the coach may mark it `confounded`.

The whole prompt is off until section 8's row for it passes. It is not clearance, and the screen never uses the word "ready". It never suggests raising the contact level. It does not read the post-sparring symptom flag; whether it should is for App Overwatch to say, and is not decided here.

### 3.3 Beside ruling C

**No answer speaks where ruling C is silent.** Ruling C is run on each episode's own readings, the same five and five the change is taken from. That is a new use of the test, so it needs approved values of its own from section 8: the gap bar covers another window and may not be borrowed (`OD:825, :835`). With no such bar, or when ruling C abstains, the answer is "not known", only the readings are shown, and the option cannot be named in section 4.3 (`docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md`, section 5, sets the same rule for the gap card).

When ruling C says "no improvement shown" and the answer is 4, the line reads: "Readings after were higher, but the checks did not support an improvement."

**"Improved after".** For one piece of work, the line may read "Improved after this work" ("improved after" is the owner's phrase), when the answer is 4 **and** both of ruling C's tests met their bar on that episode. It states an order in time, and never that the work was the cause. It is a line about one piece of work, not the lesson label, and the two are never shown under one heading. Anything stronger comes only through the approved ladder: "Improved after lesson", "Likely worked", "Worked, replicated" (OD-2026-10-17-027, ruling 2; OD-2026-12-20-001).

The screen never says "supported" about an episode. Only a gap's verdict or a lesson label may say that.

A gap's own verdict keeps its place, words and window. It is labelled "the first five check-ins after the start day", so the two are not confused.

## 4. Efficiency

### 4.1 The episode

An **episode** is one option worked on for one target, with readings on each side.

| Part | Definition |
|---|---|
| A reading | For a behaviour, one session's share of chances shown (`buildSessionRateSeries`, `pilot/patterns/inference/drift.ts:63`). For energy, one gym day's answer |
| The work | One execution, as the lesson path reads it today: one intervention, one start (`pilot/patterns/fromLedger.ts:11-18`). New: **each delivered session** is stored on it, with its day, so two sessions on one day count as two. Today it holds a count and no days |
| Before | The last 5 readings before the first delivered session |
| After | The first 5 readings after the **last** delivered session. Once section 8 sets a time limit, each must fall within it |
| Span | From the first "before" reading to the fifth "after" reading |
| Change | Average after, less average before, in the better direction |

"After" starts at the end so that the count of sessions matches the change it is set against. This differs from the gap verdict, which reads the first five after the start (`pilot/gapOutcome.ts:22-31`). That verdict is unchanged; the two windows are labelled on screen. The last stored session day sets the window, not the execution's end time, because closing late would move it.

A reading on any stored session day is in neither "before" nor "after", because a day cannot say which came first. The gap verdict treats its start day the same way (`pilot/gapOutcome.ts:27-28`).

An episode is usable only if:

1. the option and its delivered sessions, with their days, are recorded (new, section 7), and delivery is something other than `not_delivered` or `unknown` (`pilot/interventionExecutions.ts:23-26`). A planned session that did not happen has no day and is not counted;
2. **the low point is not in "before".** Left out is every reading up to the latest of four days: the day the coach chose the target, the last time the coach asked for options on it **before this option's first session**, the day this option was accepted, and, for work not chosen through "Show options", the day the option was recorded on the execution. An episode with none of these days is unusable, because nothing shows whether it began at a low point. This holds for every option and not only the first. Work counts as chosen through "Show options" only when the option recorded on the execution (kind, lineage, version, demand level) is the accepted one. Anything else is hand-picked and uses its recorded day, and its accept day is not counted, and so is work whose acceptance is dated after its own first session; an acceptance on that session's day counts as before it (App Overwatch, #3005 comment 8226857496). Asking again later never changes a past episode. For a rule gap, the readings that raised it are left out too, as `exclude_trigger` does (`pilot/gapOutcome.ts:29-31`). An episode with any "after" reading on a day that raised the gap is unusable for that gap's target (`TRIGGER_IN_AFTER`, 8226857496): those readings were picked out because they were low. They stay in the raw facts and no later reading takes their place; an "after" wholly before those days stays usable. A group picked for low scores tends to improve with no treatment [U5]. Work is never held back for this: if the coach starts sooner, the episode is simply not usable;
3. no reading is used by two episodes;
4. no other intervention on the same target falls anywhere in its **span**, and the coach's review does not call it `confounded`. The number removed this way is shown;
5. for coach-observed readings, the same coaches observed before and after, as the approved bar asks (`pilot/learningPolicyApprovedV1.ts:69`).

An unusable episode is listed with its reason and used for nothing else.

### 4.2 Three costs, never one

| Shown as | Cost from | Quality |
|---|---|---|
| Change per **session** | The count of stored delivered sessions, not of days | Best available |
| Change per **minute** | Recorded minutes. A drill's planned minutes are labelled "planned" and not used | Often missing. A template step at `conditioned` contact or above may hold no minutes (`infra/pilot_slice_postgres_workout_templates_v2_migration.sql:96-99`), so it reads "not known", not zero |
| Change per **unit of load** | Session effort x minutes [U1] over the episode's days, only when **every** attended session in those weeks has a rating and minutes (`attended` equals `rated`, `pilot/weeklySessionLoad.ts:147-151`) and the other weeks are `rest_marked` | Weakest. It stands under its own heading, "Everything the athlete did", not beside the drill's costs. A `logged` week is not enough, because it may miss up to a quarter of its ratings (`pilot/weeklySessionLoad.ts:54-62`). An episode longer than the read's five weeks needs new code. Staff-only, never a target. As proposal 021 asks, it is labelled "unvalidated in boxing", is never called a load score, and is never stored, in `improvement_drafts` included (`docs/capabilities/proposals/engine-unlock/021-adaptation-engine.md:31`) |

A cost that is missing or zero reads "not known", and nothing is divided by it.

A coach's report counts only where the coaches were checked, by the lesson path's rule (`patterns/lessonCalibration.ts`). That check reaches back 84 gym days from the last session before the work, the lessons' own window. A report from before then is listed with its day and that reason. This sets no limit on how old a reading may be. (Added in slice 8 as a named exception to its lane brief: App Overwatch, #3005 comments 8281437526 and 8281476448.)

Until section 8 passes, the screen lists the five readings before and the five after with their dates, and the costs, side by side. It shows no change, no average and no rate, because a signed change is "higher" or "lower" in another form. The starting point is the one exception, after its own simulation (section 8.1). It applies no time limit either, since only the simulation may set one: the dates show the coach how old a reading is. The last five readings before the first session are listed even when rule 2 makes the episode unusable, with that reason beside them.

**The ratio problem.** Dividing change by cost is fair only if change grows in a straight line from zero cost [U6]. If early sessions bring more gain than later ones (INFERRED; no source is claimed), a short episode looks "efficient" only because it was short. So a rate never decides an order.

### 4.3 What an order is based on

Two options are compared by the **difference between their changes**, with a range around that difference. They are compared only inside the same **band**. Bands are fixed in advance on three things:

- sessions delivered;
- days from first to last session, because growth runs on the calendar and not on sessions;
- starting level, because a later option starts where the earlier one left off and may have less room to improve.

**One answer for an option.** Its usable episodes in the same band are averaged, all of them, and section 3.2 is applied to that average and its range. If ruling C abstains on any one of them, the option's answer is "not known". Taking only the episodes that speak would pick the lucky ones. Episodes in different bands are never mixed, so an option may stand in two bands. If two bands would name different options, neither is named.

Under the simple range, an option with fewer episodes has a wider range. Its value is not pulled toward "no change", because that would favour whatever the coach already uses most, and would make a harmful option tried once look mild.

An option is **named** only when both hold:

- its own answer in that band is 4, "readings after were higher", so a useless option is never named for beating harmful ones;
- its change is **larger** than that of **every** other option it can be compared with in its band, with the whole range of each difference above zero, and there is at least one. Being merely different is not enough.

The screen says which options it was compared with, and names any option with a usable episode in the band that was left out because of a limit. The rest stay in name order.

**What is estimated, and how.**

| Part | Definition |
|---|---|
| Estimated | For this athlete, target and band: the average change of one option less the average change of the other, over the usable episodes that happened. It is not a forecast of the next episode |
| Spread | One spread for the target, pooled from how readings scatter round their own five-reading average, before and after, in all the athlete's usable episodes on that target. Each group of five gives four degrees of freedom |
| Neighbouring readings | The variance is multiplied by an allowance of at least one, chosen by the simulation |
| Range | The difference, plus or minus a Student t multiple of its standard error. An option averaged over *m* episodes contributes the spread squared, times the allowance, times (1/5 + 1/5)/*m*. The degrees of freedom are the pooled spread's. This is the **simple range** |
| Assumed | Equal spread across options and phases, readings roughly bell-shaped, and no carry-over between episodes. Section 8's generators break each of these |
| Least evidence | One usable episode of each option in the band. The exploration split may choose more, from a list fixed in advance (section 8), most likely because with one episode each no range can see effects that vary |
| Abstains | When the spread is zero (every reading the same), or any input is missing. No made-up floor is used |

**Scatter between episodes.** An option may work differently from one episode to the next. The simple range does not allow for that, so it can be too narrow, most of all for an option used often. The screen shows each episode's own change once section 8 passes. The simulation also tests a **wider range**:

- the scatter of episode changes round their own option's average is pooled over all this athlete's options on the target that have two or more usable episodes. With *m* episodes, an option adds *m* − 1 degrees of freedom. Under section 8's (d), ordering by change divided by sessions, the scatter is instead round that option's per-session fit through zero: each episode's sessions times the one gain per session that fits the option's changes with the least sum of squares, with the same degrees of freedom (App Overwatch, #3242 comment 8275103378);
- for each option, that variance divided by *m* is set against the simple figure, and the larger is used, with the degrees of freedom of the figure used. If the two options use different figures, the smaller degrees of freedom apply;
- with no option repeated, it is the same as the simple range.

The exploration split chooses between the two, by the rule in section 8. It must include no-difference cases where effects vary between episodes, and cases where one option was used often and the other once. A repeated option may become harder to name before it becomes easier, and how much is reported.

Section 3.2's answers use the same range with one option's part only. In section 8, "the truth" for row 6 is the average difference over the episodes that happened, and for rows 1 to 3 it is each option's lasting effect.

The calculation is closed-form arithmetic on this athlete's readings. No language model takes part, and no record leaves the server for it.

### 4.4 How often it can speak

| To compare two options, once each | Least needed |
|---|---|
| Energy | 20 separate check-ins, plus the readings left out by rule 2. At three check-ins a week that is about seven weeks, plus the work itself |
| A coach-observed behaviour | 20 observed sessions, by the same coaches within each episode |

Between the two options there must be about ten readings on the target with no other work on it: five to finish the first and five to start the second. Few training plans leave such a gap, so usable pairs will be rarer than the table suggests.

**The wait before starting.** Rule 2 leaves out every reading up to the day an option is accepted, for work accepted before its first session, or up to the day the option was recorded, for work picked by hand, so all five "before" readings must fall between that day and its first session. This holds for each option. At three check-ins a week that is about 12 days; for a behaviour it is five observed sessions. INFERRED: coaches will usually start sooner, so most work will give no usable episode. The app never asks a coach to wait. The simulation measures this with realistic waits (section 8), and also tests a **lighter rule 2**:

- for a rule gap, the days that raised it, worked out from the stored evaluation day, are left out, as `exclude_trigger` does (`pilot/gapOutcome.ts:262-264`). That variant is approved for Rule 7 energy only (`OD:825`), so elsewhere it is an untested idea;
- for a target the coach chose, the last N readings up to the latest of rule 2's days other than the accept day are left out. Readings older than those N may count, and so may later ones, including those before the accept day. The exploration split chooses N from a list fixed in the pre-registration;
- a second option on any target, a rule gap included, uses the last-N rule at its latest ask. Hand-picked work uses it at the day it was recorded;
- the two rules 4.1 adds hold here too (8226857496): work whose acceptance is dated after its own first session is hand-picked, and an "after" reading on a day that raised the gap makes the episode unusable.

Even then most real differences will not show. By arithmetic, with independent readings of known spread and a 5% two-sided test, two options that truly differ by one SD are separated about 20% of the time at best. Here the spread is not known but estimated, a named option must also have answer 4, and real readings resemble their neighbours, so expect less. Slice 4 therefore ends with a decision: is an order worth building at all?

### 4.5 When it abstains

| Case | What the coach sees |
|---|---|
| Fewer than two options with a usable episode | "Not enough evidence to order these." Options by name. A starting point may appear (section 4.6) |
| No option can be named | "No clear difference between these for this athlete." A starting point may appear (section 4.6) |
| Sessions, days or starting level too different | "Not compared: tried under very different conditions." |
| An option in the band has an unconfirmed heat or supervision limit | "Confirm the limits on C to compare." No option is named |
| One option named | "Larger change for this athlete, in similar work, than A and C", with its readings |
| An option whose readings went down | Listed by name with its readings. No label |
| An option never tried by this athlete | "Not tried yet", in the same list, not below |
| An option with a target the app cannot measure | "Not measured by the app", in the same list, not below |

### 4.6 A starting point from the gym

The owner's purpose: when an athlete's own record is thin, others give "a starting point", and the athlete's own record makes the adjustment. This is Option B, under every limit in section 11.1. It is staff-only. It is a separate line from the naming in 4.3, which does not change, and it appears only when 4.3 names nothing.

**The gym total.** For one behaviour, one option at one demand and contact level, and one band of sessions delivered: each athlete's average change over usable episodes (4.1), then the average of those averages. Each athlete counts once.

| Rule | Why |
|---|---|
| At least **11 contributing athletes**: the 10 of [O1], plus one | With 11, at least 10 others remain whoever the page is about, so the minimum never depends on whether this athlete is one of them. [O1] is a rule for published school results, borrowed here |
| Under-18s and adults are never in one total. An episode joins a total only if **every** reading and delivered session in it falls in one age group. One that crosses the 18th birthday joins no total; it still counts in the athlete's own record, which mixes nobody. An athlete with no date of birth joins no total and gets no starting point | The owner's limit |
| Only fields B allows are used to match | So days from first to last session and starting level do **not** match a total. Growth and room to improve are less controlled. The setting of a reading is not on B's list either, so a total cannot tell a gain seen only in practice. Training experience is allowed but left out, because it would split the groups further |
| **No total for energy** | Its readings are check-in answers, which B may not use |
| A coach's report that came from a pose draft is left out | B bars video and pose data. Such a report names its draft (`infra/pilot_slice_postgres_behaviour_drafts_migration.sql:4-9`). An episode with a reading that rests on one joins no total; its readings are not chosen again without it |
| Only "shown" or "not shown" is read from a behaviour report, never its text | B bars behaviour notes |
| No total across bands or age groups is shown | A small group could be found by subtraction |

**Keeping one child from being worked out.** A total is a fixed snapshot.

- **A new total is shown only if at least 11 of its contributions have never been in any total shown before** for that option, in any band, under any approved values, including one taken down. In any mix of totals, the newest one then holds at least 11 contributions that no earlier one holds, so whatever adding and subtracting leaves still covers 10 athletes besides the one being viewed. INFERRED from [O1]. Comparing totals in pairs is not enough: three can each differ by 11 and still leave one child. Row S7 is a hard rule in the app too, not only in the simulation.
- The check uses random ids, one for each contribution, that hold no result and no athlete. **An id changes only when that athlete's own records behind it change:** another usable episode, one that stops being usable, or a corrected one. A setting that moves every figure at once, such as a behaviour's direction or new approved values, changes no id. If the records go back to what they were, the earlier id comes back. Otherwise one such change would make everybody look new, and one child could be found by subtraction.
- **Counting to 11.** A contribution counts as never shown only if it holds an episode, or a corrected reading, that was never behind a shown total. So merging two bands makes nobody new. A changed contribution has a new id and counts once. It does not count if its figure, worked out in the same way, comes out the same. The server keeps the link from an athlete's contribution to its id until the final purge, when only that link goes. So an athlete restored before then with the same records does not count either.
- **When a total comes down.** It is judged on the episodes it was made from. It is taken down whole, with nothing recalculated, as soon as one of **those** would no longer be used, or would give a different figure or age group, for any reason. Examples: an athlete deleted; an episode or one of its readings corrected; `confounded`; other work on the same target recorded later inside its span (4.1, rule 4); a corrected date of birth; a behaviour's direction set or changed.
- **What leaves it up.** A new episode or a new athlete: they count toward the next total. A correction that changes nothing used, such as a typo in a note. New approved values that would use the same episodes in the same band.
- If the change is undone, the same snapshot may be shown again with its first date, because it reveals nothing new. If a newer total was shown meanwhile, the newer one stays. One taken down for a deletion never returns.
- A coach may guess from a take-down who was in it. That is accepted: it shows membership, never a result. Slice 21 records the kind of cause and the account that acted, never the athlete.
- A snapshot also has a maximum age, set with the other approved values, after which it is taken down.
- Totals are shown **only together with a starting-point line**, for the options that line compares. Two bare numbers side by side would read as an order that nothing has tested. With no line, the screen says "No starting point from this gym", unless the athlete's own record names an option.
- What is shown is the full snapshot total, "10 or more athletes" and the date. It never shows a figure with this athlete taken out, the adjusted figure, the exact count, who is in it, or how this athlete compares with it.
- **The cost:** in a small gym a total can hardly ever be replaced, and one corrected episode takes it away. With 12 contributors, 11 contributions must be ones never shown before: from a new usable episode of the same option in the same band, or from an athlete joining. That may take years, and once the maximum age has passed a small gym may have no total at all.

**The adjustment.** For each option the starting value is the gym total, with this athlete's own share taken out on the server. It counts as **K episodes**:

`adjusted change = (m x own average + K x gym average of the others) / (m + K)`, where *m* is this athlete's usable episodes of the option in the band, at whatever age they were done, because they are this athlete's own. The gym total is the one for the athlete's group today.

With no episode of their own, the value is the gym's. Once *m* is larger than K, the athlete's own record counts for more than half, and its share keeps growing. K is one number for every option, chosen by simulation from a list fixed in advance. None is proposed here.

**The range.** The own part has the error of section 4.3. For the gym part, S² is the variance between the *n* contributing athletes' averages. Two forms are tested, and **neither is the starting pick**: the exploration split chooses.

| Form | Error of the gym part | What it speaks about |
|---|---|---|
| Wide | T² + S²/n, where T² is S² less the part due to reading error, and never below zero | This athlete's own lasting effect. With no own episodes it speaks when athletes respond alike, and rarely when they do not. With few athletes T² is itself uncertain, so S5 may find it too narrow |
| Narrow | S²/n | The mix itself: the gym's average, moved toward this athlete. It speaks more, and says less about this athlete |

Each part is multiplied by its share squared and the parts are added. The error of a **difference** adds both options' errors. That treats them as independent, which athletes in both totals break, so 8.1 varies the overlap. The smaller degrees of freedom apply; with no own episodes, the gym part's. If S is zero, nothing is said.

**When the line appears.** All must hold, within one session band, using the totals for one age group:

1. the option's adjusted change has its whole range above zero, and so does the difference between it and **every** other option with a total, of which there is at least one. An option left out because of a limit is named, as in 4.3;
2. no limit stops it. An option past a limit is never the starting point. Every option with a total needs its heat and supervision limits confirmed first, tried or not; while one is unconfirmed, no line is shown for that band (section 6);
3. the practice-only guard of section 5 does not stop it. That guard reads this athlete's **own** episodes, so it does not apply to an option they have not tried;
4. the option's own average, if there is one, did not go the wrong way.

**Ruling C is not used here** (call 22). The line is never an answer about one piece of work, so it may appear where section 3.3's answer is "not known". Baselines that were already rising are therefore a required case in 8.1. Where a card also says "the checks did not support an improvement", the line adds: "This answers a different question: where to start, not whether that work helped."

If two bands point to different options, nothing is shown. If the athlete's own record names an option, that line stands alone.

**What the coach reads.** The words follow what was calculated:

> *No own episodes of these options:* Starting point from this gym: the average change was larger after A than after B or C, across 10 or more athletes for each. It is not this athlete's record, and it does not say A was the cause.

> *Some own episodes:* Starting point: with this gym's averages and this athlete's own 3 episodes taken together, the change was larger after A than after B or C. It does not say A was the cause.

If the totals shown point to another option that no limit stops, the second line adds: "On the gym's averages alone, it was larger after B." Options with no total stay in the list as "no gym total".

**What it cannot tell.**

- Coaches choose work by need, so athletes given A may differ from those given B. With age left out, growth cannot be told from training.
- An athlete who responds less than the gym to everything will look worse on the options they have tried than on those they have not, and the other way round for one who responds more. The simulation must include both.
- A gym average may be a gain seen only in practice, because the total does not know the setting.
- A coach may still guess who is in a total. And 11 athletes with usable episodes of one option in one band will be rare (INFERRED). Slice 20 ends with a decision: is it worth building?

## 5. The recommender

**When.** A coach opens a confirmed gap, or picks a target, and presses "Show options". Once the next-step prompt is switched on, it is a third way in. Nothing is drafted by itself.

**1. Gather options** from the gym's own library and records:

| | From a gap or a target the coach picked | From the next-step prompt, or when the coach asks for a harder option |
|---|---|---|
| Drills | Active drills whose primary **or secondary** skill matches the target's (`pilot.drill_library.skill_id`, `pilot.drill_secondary_skills`), and their coach-set easier links | A drill that names the current one as its easier option (the link read the other way: INFERRED to mean harder, so it is worded "the current drill is recorded as an easier option for this one"); the next demand level, A to B to C, with its review mark shown when its text is a draft or a scaffold |
| Workouts | Active templates with an item on such a drill | The same, at the next level |
| Work this athlete has already done | Any drill or workout with an episode for this athlete on this target, if it is still active, whether or not its skill code matches. Without this, a drill accepted from the full list could never be compared later | The same |
| Nutrition | Logged energy or protein **below** a target the coach has already set, from the rule already planned for it (`docs/current/NUTRI2_PLAN.md:269-270`). From slice 18, also a drafted number (below) | None |

- A library drill reaches an athlete only through the gym's own drill (`pilot.drills.reference_drill_id`). An option with none says "not in the gym's drills yet". A drill that still needs a coaching cue is shown as not assignable yet.
- Drills with no skill code cannot be matched. The screen gives the count and links to the full list. Until more are coded, that count will be large. Secondary skills add almost nothing yet: the seed file has one.
- **Energy has no skill code.** For an energy target no drill is matched, so the list holds only work this athlete has already done for energy, and says so. The coach picks from the full list. Picked on this screen, the drill is accepted and has an accept day, so the work can give an episode if five readings fall before the first session. Picked anywhere else, it has only the day it was recorded, normally the day the work starts, and will rarely give one.
- **The nutrition pointer is the same at every age**, following the owner's "Like adults". It speaks only when logged intake is below the coach's target, so it never suggests eating less, to anyone. The rule behind it is off until the coach also sets a day count, and it needs a low end to the target. The wording is about the log: "Logged energy was below the target on N of the last 7 days. Food may not all be logged." For a minor, the coach-set limits are asked for first, as for every option (section 6).
- **The drafted number (slice 18; Question 2, B2).** The coach asks, edits and saves; nothing is set by itself. During a weight-cut plan it is shown with the plan's status, as the pointer is. A minor's limits are asked for first.
  - **It is a daily need, not a resting estimate.** NUTRI-2's adult equations (Mifflin-St Jeor, Cunningham) stay what they are: a helper about resting energy, with the floor "do not drop below the athlete's RMR" (`docs/current/NUTRI2_PLAN.md:177-180`; order 8147981404 says they are resting estimates). They are never offered as the daily number, and the two are shown under separate labels.
  - **One source at every age:** the 2023 DRI equations [O2], cited with the page and the equation used. Its child equations cover ages 3 to under 19, and its adult equations 19 and over, with a separate equation for each sex and activity category (App Overwatch's copies: comments 8146695945 and 8148089457).
  - **An 18-year-old gets the child equations**, because the source's own split puts them there: its child table runs to "<19 years", and its adult one is headed "Adults 19 years and older". The app still treats them as an adult in everything else.
  - **Inputs:** age, height and weight; the activity level and the sex term, which the coach picks (the app stores no sex, and the activity level moves the result a lot). If any is missing, no number is given and the screen says which. The dates of the height and weight used are shown, because a growing child's old height gives a number that is too low. The sex term is used once and not stored, as in NUTRI-2.
  - The source stands beside the draft, with "general-population estimate, not made for athletes". That label is this design's own caution: App Overwatch found no note about athletes on the page. It is never offered as a target for changing weight. NUTRI-2's youth reference stands beside a minor's macros. This design settles the energy number only. Whether a protein or other number is drafted, and from which source, is left to slice 18's plan: Question 2 covered those too, and the owner's answer is not narrowed here.
  - **Pregnancy and breastfeeding are not covered.** The source has separate equations for them. The app stores no such field and does not ask, so a fixed line stands beside every drafted number, whoever it is for: "This number does not cover pregnancy or breastfeeding".
  - No energy number is drafted for anyone until [O2] is recorded as approved, for that age group.
- **A weight-cut plan is not an option here, for any athlete.** Plans, the youth margins and their checks belong to NUTRI-2 (N2-9b for under-18s). The pointer still shows during a plan, because a shortfall during a cut is what a coach most needs to see. Beside it stand the date the target was set and the plan's status: a link to the active plan, "no active plan", or "plan status could not be read". When both dates are known and the target is older than the plan, it adds "This target was set before the current plan." Today the status is always unknown, because no reader for plans exists yet (`pilot/nutritionRecoveryRules.ts:38`). NUTRI-2's own coach alerts are not changed.

**2. Check limits** (section 6).

**3. Order**, or abstain, inside one target and one kind. Drills, workouts and nutrition are never ordered against each other. This athlete's own episodes are the only evidence for naming. The gym's starting point is a separate line (section 4.6).

**4. Show why.** The episodes behind each option: dates, sessions, days, readings before and after, costs, "in practice only" where it applies, the drill's stop rules, and whether the drill asks for coach authorization.

**5. The coach decides.** Take one, take none, or pick a drill from the gym's full list, which is unchanged. **A drill picked from the full list on this screen is an acceptance like any other** (call 17): it is checked against the limits in the same way, and its accept day counts under rule 2. This is for a drill; a workout picked from the full template list is hand-picked work. A minor with a limit missing gets no draft, so nothing can be accepted from this screen until it is set. A reason is optional, one tap.

**Words.** The words "worked", "proved" and "failed" are not used (`docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md`, section 4.5). This design adds "best", "ready" and "recommended for" to that list. The first build uses fixed text only. A later AI-written sentence would go through the F2 draft path and its checks (`pilot/shadowCoachRecommendation.ts:464-471`).

**Guards, and what enforces each:**

| Risk | Enforced by |
|---|---|
| Rewarding what is easy to measure | Order only inside one target; unmeasured, uncoded and untried options named in the same list; simulated |
| Short episodes, growth, low starting points | The three bands and rules 2 to 4; simulated |
| Practice-only gains | An option marked "in practice only", or whose settings are not known, cannot be named, unless every compared option is the same |
| A coach's optimism | Outcome reviews never enter the comparison; the count of episodes removed is shown |
| Locking onto the first thing tried | No pull toward familiar options; "not tried yet" is not placed below |

## 6. Limits as data

Limits are read before any ordering, for every option. **An option past a limit is taken out of the ordering and listed under its own heading, "Past a limit a coach set", with the limit it passes. The coach can still choose it.** This follows the owner's ruling: name the limit, and the coach decides (OD-2026-10-10-004, ruling 2). The ruling is about a coach asking for something past a limit; here the app lists it, so it is kept apart and never named or suggested.

| Limit | Read from | How an option is checked |
|---|---|---|
| Contact stage | `highest_allowed_stage` (`pilot/athleteContactCaps.ts:44-47, :79-82`) | Compared with the option's contact level. For a drill, the higher of the drill's level and the chosen demand level's. For a workout, the highest across all its items, each taken at the higher of its stored level, its drill's level and the demand level at its scale level. An item with no scale level is taken at its drill's highest demand level, because the coach picks the level at delivery. That highest level is for this limit only, where the coach still decides; for the medical check, see below. A free-text item stores a level too, but it may only be the default, `none` (`infra/pilot_slice_postgres_workout_templates_v2_migration.sql:81`), so it is not trusted: a workout holding one is not ordered and says why |
| Hard or open sparring days in 7 | `max_hard_open_sessions_per_7_days`, and the count of hard **or** open days (`pilot/sparringExposure.ts:639`) | A sparring-level option that would pass it is listed with the limit. No running total is shown |
| Heat minutes per session | `pilot/athleteMinorLimits.ts:50` | **No drill or template stores heat exposure** (searched both migrations), so code cannot check it. The limit is shown. The coach confirms the option fits before it is compared, and for a minor also at accept |
| Supervision | The coach's own words (`pilot/athleteMinorLimits.ts:52`) | Code cannot compare text. It is shown word for word, and confirmed in the same way |
| Weight-cut percent of body weight | `pilot/athleteMinorLimits.ts:51` | No option here is a weight cut, so there is nothing to compare. For a minor it is still asked for, and NUTRI-2's plans apply it |

**An option is not compared or named until its uncheckable limits are confirmed.** Where the athlete has a heat or supervision limit set, each option that could be compared carries a "fits this limit" confirmation in the list, for a minor or an adult. It appears only once naming is switched on (slice 16) and at least two options in a band could be compared, or once the starting point is (slice 23), for every option with a gym total in a band where at least two have one. Option D never asks for it. Confirming is not an ask under rule 2.

**Skipping one must not change the winner.** While any option with a usable episode in the band is unconfirmed, none in that band is named, and the screen says which to confirm. If the coach answers that an option does not fit, it is treated like one past a limit: out of the comparison, and the line about any named option says so by name. So every limit is dealt with before any ordering, as the work item asks. The coach can still accept an unconfirmed option.

Accepting is separate. For a minor, the coach confirms both when accepting an option, for that option, in every version of the screen; a confirmation already given in the list is not asked for twice unless the limit changed. For an adult who has either limit set, it is shown beside the option at accept, and accepting asks for no confirmation, because no ruling asks for one. The app stores who confirmed, when, and which limit rows were shown. These two steps are how a limit that code cannot check is asked about; they are part of call 5.

**Missing means ask.**

- For a minor, or an athlete with no date of birth, all four coach-set limits must be set before options are listed. This is the rule SHADOW's text draft uses (`limitsStopReason`, `pilot/shadowCoachRecommendation.ts:552-561`). The screen names what is missing and links to where a coach sets it.
- That function does not look at the 7-day number. For a minor with none set, sparring-level options are not ordered, and the screen asks for the number. If the coach accepts one anyway, the accept step asks again: set the number, or confirm going ahead without it. The answer is stored.
- For an adult, a limit that is set applies, heat and supervision as set out above, and one that is not set stops nothing.
- A limit that cannot be read is never read as "none". For a minor it stops the list and says so. For an adult the option it touches is not ordered. `limitsStopReason` lets an adult's unreadable contact cap through (`pilot/shadowCoachRecommendation.ts:554-555`), so this design adds that check beside it.
- Limits are read again on accept, **and again when the work is issued**, each time at the option's effective contact level (the higher of the drill's and the demand level's). If one changed, the coach is shown the change and asked again; the choice stays with the coach.

**Not limits, and treated as ruled:**

- **Training holds** warn and remove nothing. The hold is shown above the list.
- **Medical restrictions** (USA Boxing records; OD-2026-11-10-002, narrowed by OD-2026-11-15-007): assigning a sparring-level drill is already refused (`pilot/medicalRestrictions.ts:926-934`), so such an option is listed with that reason. That check reads only the drill's own level (`pilot/medicalRestrictions.ts:905-917`). The label here uses the higher of the drill's level and the demand level, as the contact check does. In the seed file no demand level is above its drill's, so the two agree today. Slice 14 adds the check at the higher level for options issued from this screen (section 7.2). **A level nobody has picked yet is not refused.** For a restricted athlete, if a step with no scale level could reach a sparring level, the coach is asked which level will be used, that level is stored on the step, and the check runs at that level. The same gap on the app's other routes is not changed here and is passed to App Overwatch.

Limits are not shown to families; nobody has decided that (`pilot/athleteMinorLimits.ts:44-46`).

## 7. The loop

`target → options → coach accepts → work issued → delivered → readings → verdict and episode → next time`

### 7.1 Where it closes, and where it does not

| Target | Drills matched | Ruling C verdict | Episodes |
|---|---|---|---|
| Energy, from a Rule 7 gap | None: energy has no skill | Yes, for the gap, once an organization admin ratifies the bar | Raw readings, for a drill the coach accepts from the full list. Answers and order only with an episode bar, and rarely even then (section 5) |
| A behaviour | Yes, where drills are coded | On hold (queue 8 to 12) | Raw readings once a direction can be set (#3085 PR b). Answers and order only after the lesson path and an episode bar |
| Attempts at a drill | The drill itself, once attempts name one (#3084 and its PR 2) | No bar exists | Not in the first build |
| Test-day numbers | None | No bar exists | No: about four readings a year |
| Other rule gaps | None directly; the coach may pick a behaviour | None (`pilot/gapOutcome.ts:105-122`) | Through that behaviour |

### 7.2 What is reused and what is new

| Step | Reused | New |
|---|---|---|
| Target | `pilot.progression_gaps`; `pilot.behaviour_keys` | The coach's choice of target, and its day, stored on `improvement_drafts`. Work picked anywhere else has no draft, so it has only the day it was recorded on the execution |
| Options shown | | **Table `improvement_drafts`**, append-only, with what the coach chose, and each "fits this limit" answer with the list as it stood after it, as later rows that point to the first: options in the order shown, reasons, demand and contact level, limits passed, limit rows shown, the coach's confirmation, algorithm version, the target, the day it was chosen, the day of the ask, what the coach chose, a drill from the full list or "something else" included, and the optional reason. It holds only lists a coach asked for. The rule that machine suggestions are never stored (`pilot/progressionSuggestions.ts:33-38`) belongs to gap suggestions and still holds for them |
| Accept, once | A request key with a unique index, as an issued workout has (`pilot/workoutIssues.ts:46, :125-126`) | **One final outcome per draft: accepted, or closed without accepting.** Both are rows of one kind under one unique index on the draft, so a draft can never hold two, and an outcome is never edited or removed by a screen. An acceptance names the exact option (kind, lineage, version, demand level). Sending the same request again returns the first result and writes nothing. The same key with a different option, or any second outcome for the draft, is refused as a conflict that names the outcome already stored, as an issued workout does (`pilot/workoutTemplates.ts:1034-1038`). If the option's version has been replaced since the list was drawn, the coach is shown that and asked again. The acceptance has an id of its own, and issuing uses that id and nothing else to say what to issue. The limits, the version and the confirmations are checked on the same transaction that writes, under the locks named below the table |
| Accept, what is written | `pilot.shadow_recommendations` and `pilot.shadow_decisions`, their columns and audit entries | The functions that create, decide and record each open their own transaction today (`pilot/shadowRecommendations.ts:79, :187`; `pilot/shadowDecisions.ts:58`). Each needs an optional client so the three commit together. The recommendation's text and expected outcome are required; they come from the option's fixed text, which the coach can edit. The optional reason is stored in `improvement_drafts`, so F2's tables are not changed |
| Plan | `pilot.intervention_protocols`, with `behaviour_key` | Filled from the option, for this athlete only. The coach edits the problem, hypothesis and expected outcome; the table requires all three |
| Issue the work | With a gap, `assignDrill` (`pilot/progression.ts:435`). With none, `issueCoachCard` (`pilot/coachCards.ts:135`), which needs no gap, so no gap is filed that a family would read. Neither takes a demand level. A workout, `issueWorkoutTemplate` (`pilot/workoutTemplates.ts:1069`) | The link from the draft to what was issued, with the demand level and contact level stored on the draft and later on the execution. The card copies the drill's own text and takes no other wording (`pilot/coachCards.ts:99-111`), so **the chosen level, A, B or C, gets a field of its own on the assignment** (written only for a single drill issued from this screen; for a workout step the card reads the step's own level, as today), and that is all the athlete's card, or a linked parent's view of it, gains. No athlete or parent route reads `improvement_drafts`. The athlete's drill page already opens at a chosen level when it is given one, as it does for a workout step (`apps/web/app/athlete/progression-intelligence/page.tsx:871`), so how level text is shown does not change. On the issuing transaction (`assignDrill` and `issueWorkoutTemplate` open their own, so each needs an optional client), when the higher of the drill's and the demand level's contact level is one of the two sparring levels (`isGatedContactLevel`), the medical check runs (`assertNoMedicalRestriction`, `pilot/medicalRestrictions.ts:691`), as an issued workout already does (`pilot/workoutIssues.ts:98-104`), because the check inside both functions reads only the drill's own level. The steps of a workout issued from this screen are checked in the same way, each at its own level; a free-text step has only its stored level. Work below those levels is issued as today. This applies the ruled gate; it adds none. Issuing is its own step after accepting: it can be tried again, and the decision stands if it fails. Each acceptance is issued at most once: the work and its link are written in one transaction, under a unique index on the acceptance, for the accepted option and version only, and a retry returns the work already issued. The limits and the version are checked on that same transaction, under the locks named below the table. If a limit changed, nothing is written, the coach is shown the change, and sending the confirmation issues the work. This matters because `assignDrill` makes a fresh id on every call (`pilot/progression.ts:451`) |
| Deliver | `startExecution` (`pilot/interventionExecutions.ts:284`), with decision, trained setting and start time (#3072); `delivered_on` for a rule gap (`pilot/gapStartDay.ts`) | **Which option it was**, in fields of its own: kind, lineage, version, demand level and the day it was recorded; and each delivered session, with its day. Both carry over when an execution is corrected. The trained-setting key keeps its nine words; no `drill:` key is sent from a screen (comment 8071569751) |
| Verdict on a gap | `assessGapOutcome` and the v2 bar, inside its ratified scope only (`OD:825`) | None |
| Verdict on a lesson | The converter, evaluator, holds and labels of queue 8 to 12; the snapshot rule of #3090 | None. While lessons are held, no lesson claim is made |
| Episode | Computed on read (section 4.1) | The comparison, as a pure module |
| Coach's review | `pilot.intervention_outcome_reviews` | None. `confounded` removes the episode. "Improved" is the coach's judgment and stays out of the comparison |

**Keeping a check true until the write.** One transaction is not enough: `withTransaction` is a plain `BEGIN` and `COMMIT` (`pilot/db.ts:209-215`), so another coach could change a limit between the check and the write. Accept and issue therefore take these locks first, always in this order, and read the limits, restrictions and versions only afterwards, in a later statement on the same connection (today's readers use the shared pool, so slices 13 and 14 give them the transaction's client):

1. the draft row, `FOR UPDATE` (accept), or the acceptance row (issue). Closing a draft checks no limit, so it takes this lock only;
2. the library drills, then the template, `FOR SHARE`, as the workout issue does today (`pilot/workoutTemplates.ts:967-1007`);
3. the gym's drills, in id order: `FOR NO KEY UPDATE` on every version of the drill where the issue may bring it up to its newer version, because that update takes the row for itself (`pilot/workoutTemplates.ts:1158-1160`; `pilot/drillVersioning.ts:418-429`), and not `FOR UPDATE`, which a card being given out on the drill would wait for; otherwise `FOR SHARE`. Neither these nor the athlete's row (4) is waited for, because today's buttons take them in another order: the coach is told to try again;
4. the athlete's row, `FOR UPDATE`. Limits are added as new rows and never edited (`pilot/athleteContactCaps.ts:195-198`), so locking the old ones would not stop a new one. A new contact cap, limit, medical restriction or sparring entry refers to the athlete's row (`infra/pilot_slice_postgres_athlete_contact_caps_migration.sql:60`, `infra/pilot_slice_postgres_athlete_minor_limits_migration.sql:83`, `infra/pilot_slice_postgres_medical_restrictions_migration.sql:95`, `infra/pilot_slice_postgres_sparring_exposure_and_load_migration.sql:92`), so the database makes it wait for this lock. The athlete comes after the drills because today's workout issue reaches the athlete last, when it inserts the assignments;
5. the athlete's medical restriction rows, `FOR SHARE`, because a release date edits a row in place (`pilot/medicalRestrictions.ts:363`).

Which drills to lock comes from a plan made before the locks, so the plan is checked again after them. If it changed, nothing is written and the coach is told to try again.

Nothing slow happens while the locks are held: no person is waited for and no language model is called. A short lock timeout is set, as `pilot/gapStartDay.ts:74` does. If the database still ends one side, for a timeout or a deadlock, nothing is written and the coach is told to try again; the same request key makes that safe. `pilot/drillEasierLinks.ts:81` already answers a deadlock with a message of its own.

INFERRED from how PostgreSQL's row locks and foreign keys work; the tests in slices 13 and 14 prove it, each with two connections: a cap, a limit, a restriction and a drill version changed between the check and the write; accept against accept; accept against close; issue against issue, for one athlete and for two athletes with the same drill; and issue against today's workout issue and against the deletion purge, where the test also shows that a purge the database cancelled completes when it is run again.

**Who may read and write the new records.** This covers `improvement_drafts` and its later rows, the option and session fields on an execution, and the confirmations on an acceptance. The confirmations given at issue are on the link from the acceptance to the work (`improvement_issues`, slice 14): the same rules, but for deletion.

| | Rule |
|---|---|
| Roles | The roles of the existing SHADOW recommendation routes (`DECISION_LOOP_ROLES`, `apps/web/app/api/pilot/shadow/recommendations/route.ts:25`), and no new one. No athlete, parent or platform-owner route |
| Athlete | `assertActorCanAccessAthlete` on every read and write (`pilot/access.ts:384`), against the athlete stored on the row and not the one in the request. As everywhere in the app, a coach reaches every live athlete of their own gym (`pilot/access.ts:398-403`) |
| Gym | The organization comes from the signed-in person, never from the request, and is part of every key and join |
| Fields | Only those in the next table. A slice that needs another field adds it there first. A read never returns a whole row, and an unknown field in a request is refused |
| Refusals | A record that does not exist and one the person may not see give the same answer (`hiddenNotFound`, as `apps/web/app/api/pilot/shadow/recommendations/decide/route.ts:88-97` does) |
| Deletion | De-identified at the final purge, but for the link, which is deleted with the athlete, as set out under **Deletion** below |
| Tests every route below must have | Refused: no sign-in, an athlete, a parent, the platform owner, a coach of another gym, a deleted athlete, and a record of another gym named by its id |

| Route (slice) | Accepts | Returns | Its own refusal tests, besides those above |
|---|---|---|---|
| Readings around the work (8) | Athlete; gap or target | Readings and dates; delivered sessions with their days; costs; settings, with "in practice only" where it applies; option name and version; holds or restrictions that overlapped; why an episode is unusable. From slice 16: the answer and its range | A gap of another athlete |
| Other raw facts (built in 7, read in 15) | Athlete | Tier changes with direction; test-day changes with height; load, its coverage and check-in flags | None of its own |
| Record the option and sessions (writer 9, route 10). The existing `apps/web/app/api/pilot/coach/intervention-executions/route.ts` is extended, not copied | Execution; option kind, lineage, version, demand level; delivered sessions with their days | The same, as stored | An execution of another athlete; an option of another gym; a session day in the future |
| Show options (table 12, route 15) | Athlete; gap or target; whether a harder option was asked for | Draft id. For each option: name, kind, version, levels, review mark, whether it is in the gym's drills and can be assigned, stop rules, whether it needs coach authorization, the limits it passes, and its episodes. Above the list: the heat and supervision limits in the coach's own numbers and words, hold and restriction warnings, what is missing, and how many drills could not be matched. For a nutrition pointer: the logged shortfall, the target's date and the plan's status. From slice 16: the named option, what it was compared with and what was left out | A minor with a limit missing gets no options |
| Accept (13) | The account the save was made on, which must be the one signed in; draft id; one option on it, or one drill from the gym's full list with its demand level; request key; the limit rows the coach was shown; confirmations, those for a changed limit included; whether the coach goes on without a 7-day number; edited text; optional reason, one of three codes | Acceptance id; draft id; whether it was already accepted; the day; the reason; the option with its contact level and whether it came from the full list; decision id; how the gym stands to each of its drills. Or, with nothing written: the limit rows in force, which limits changed, the contact stage or 7-day number this option passes, and what must be confirmed; or the limits that are missing or could not be read | A minor with one of the four limits missing; an option neither on the draft nor an active drill of this gym; the same key with another option; a second outcome for one draft, accepted or closed; a minor's confirmation missing; a minor's sparring-level option with no 7-day number and no answer to that ask; a changed limit not confirmed |
| Close without accepting (13) | The account the save was made on, which must be the one signed in; draft id; request key; "none" or "something else"; optional reason, one of three other codes | The stored outcome: its id, the draft id, which of the two, the reason, the day, and whether it was already closed | A draft already accepted or already closed; a repeat of the same request writes nothing |
| Issue (14) | The account the save was made on, which must be the one signed in; acceptance id; the limit rows the coach was shown, and which of them they were shown the option passes; confirmations of any limit that changed since, or that the option passes only now, by those rows | Id of the assignment or workout, and its status; for a workout, how many steps it has and the names of the drills it brought into the gym's own or up to a newer version; whether it was already issued; the notes of today's own assign: a training hold, a medical restriction on file, and the athlete's app notes for work at a sparring level. Or, with nothing written, the limit rows in force and what changed, is passed or must be confirmed; the limits that are missing or could not be read; or the id and status of work that was issued and then cancelled | A repeat writes nothing; a restricted athlete at a sparring level; an acceptance of another athlete; a changed limit not confirmed |
| Choices of an athlete (15c-3) | Athlete | Not given out: the option with its name, version and level; the target; when it was decided, by whether this account; the coach's two texts; the limit rows as shown; why it cannot be given out today; a workout's untested drills. Given out and not started: the same without the last three, the day, and the number of steps | An athlete out of reach, deleted or purged: the one 404 |
| The existing assignment read (14) | No change | Adds the level, A, B or C, and nothing else | An athlete and a parent see no limit, reason, draft id or acceptance id |
| "Fits this limit" (16, or 23 if that comes first) | Draft id; one option on it; fits or not | The list as it now stands | An option not on the draft |
| The next-step prompt (16) | Athlete; target | The prompt or nothing, with any hold or restriction warning | None of its own |

Limits go to staff only, in every row. If the accepted drill or workout version was replaced before issuing, nothing is issued and the coach asks for a new list; that is a new draft, so the one-outcome rule does not stand in the way.

Starting the work is a separate act, later than accepting, because a plan is not a delivery.

**No active set, no starting point.** Its own values (K, the form of the range, the confidence level, the least number of own episodes, the maximum age), and those carried over from the first simulation, go into an approved set that an organization admin ratifies, as below. Without one in force for the gym, no total is made and no line is shown: slice 21's writer stays idle until slice 23's values are ratified. When a set is replaced, a total stays up only if the new set would use the same episodes in the same band.

**Bars.** Reused with no change: 5 before and 5 after, ruling C's two tests, and the gap bar with its scope. New: one approved set holding ruling C's values for episodes and the comparison's own values, put in force the same way: frozen in code, then ratified by an organization admin.

**The starting point's own rules (slice 21).** The table of contributors is read by the server only: no route returns it, and no log names it. The other rules above apply, with one more test in each slice: a request can never lead to a total on fewer than 11 athletes.

**Deletion.** Coaching records are to be kept de-identified at the final purge (OD-2026-10-06-023, ruling 5, `OD:12575`). The working example is `pilot.behaviour_observations`: the athlete becomes a token and names are scrubbed from notes (`docs/DATA_RETENTION.md:363-371`). `improvement_drafts` follows it, with links to deleted rows emptied. The link from an acceptance to the work issued for it (`improvement_issues`, with the confirmations given at issue) is deleted with the athlete instead: the record kept is the acceptance, and the link holds the acceptance's id, ids of rows that go with the athlete, and their limit rows; who issued the work, when, and what was confirmed then go with it (App Overwatch, #3005 comment 8299302130). Decisions and recommendations are not an example to copy: the purge job names neither, so they are deleted with the athlete today. The slice that adds `improvement_drafts` also adds it to the purge; the link needs no step there, because its keys delete it. Each slice adds its table to the privacy list (`pilot/privacyTiers.ts`).

## 8. Simulation first

No change figure, no range, no "higher" or "lower" about readings, no next-step prompt and no order is shown until this has run and two AI reviewers have approved the values. This is about the athlete's own record; the gym's starting point waits for a simulation of its own (section 8.1). The plan follows items 8a and 8b (`research/sim/results/item8b/PREREGISTRATION_8b.md`) and lays out aims, data, targets, methods and measures in the ADEMP form [U10]. Its rules are merged before any run [U11]. Seeds, splits and the "hold-out runs once" rule are item 8's. **Synthetic data only.**

**Aim.** Does a coach with this draft get more true improvement from the same number of sessions than the same coach without it, and does the draft stay quiet when it should?

**Made-up athletes.** Each has a few options with true effects on a target, some also in a second setting. These vary:

| Varied | Why |
|---|---|
| No option differs from another | Any order is a false order |
| One is better, slightly or clearly; one is harmful | Can it be found, and is harm hidden? |
| Unequal numbers of episodes | Familiar options must not win by habit |
| Gain levels off with sessions | The ratio problem |
| One option after another: carry-over, less room to improve, neighbouring windows | Being second must not look like being worse |
| Steady growth, with options of equal sessions and **unequal weeks** | Growth must not make an order |
| Targets picked at a low point; one drill saved for bad weeks | Regression to the mean, and picks tied to need |
| Fast gain in practice, none elsewhere; the truly better option not measured | Must not be favoured; must not be pushed down |
| The same option working differently from one episode to the next | The simple range does not allow for it, and no range can see it with one episode each |
| A hold or restriction that overlaps an episode, marked by the coach or not | The readings around it may not be the work's |
| Readings that resemble their neighbours; check-ins skipped on tired days; a change of coach; unfavourable episodes removed by the coach | Real records are like this |
| The wait between accepting and starting, drawn mostly at 0 to 2 readings | Most real work may give no usable episode; row 5 must show it |
| Behaviour readings that are shares of a few, unequal chances in a session | A share from two chances is far noisier than one from ten |
| A coach asks after every session, or ends the work after a good or bad day | Repeated looks and chosen endings raise false orders |
| Limits missing or changed midway | Section 6 |

**At least one generator must break the comparison's own assumptions** (slow drift, clumped bad weeks, a bounded 1 to 5 scale), so that it cannot simply check itself.

**The app's own code is what is tested.** The comparison and the limits module are written in TypeScript first, unwired, with golden vectors; the Python copies must match them before any run (`research/sim/README.md`).

**Compared.** (a) the coach's usual pick; (b) random; (c) usual pick plus this draft, where the coach's own pick stands when the draft is silent and the coach follows it only some of the time; (d) ordering by change divided by sessions; (e) ordering with the pull toward "no change"; (f) an all-knowing pick, as the ceiling. The usual pick is a made-up coach who favours familiar drills and knows the true effects imperfectly, from guessing to nearly all-knowing.

The choice between (c), (d) and (e), between rule 2 as written and the lighter rule in section 4.4, and between the simple and the wider range in section 4.3, is made on the exploration split only, and committed. So are the choice of N and the least number of usable episodes per option, each from a list fixed in the pre-registration (for the second, for example 1, 2 or 3).

**How an arm wins.** On the exploration split an arm is eligible only if it passes rows 1, 2 and 6. Among the eligible arms, the one with the most true gain is chosen. If none is eligible, the result is "none supportable" and the hold-out is not run. This is item 8b's order: hold the error rate first, and only then compare how much is found (`research/sim/results/item8b/PREREGISTRATION_8b.md:84-90`).

**What counts as no difference.** For row 1, in both splits, options with equal **lasting** effects are a no-difference case, even when effects vary between episodes. Row 2 judges the worse option by lasting effects too. The amounts of variation are fixed in the pre-registration.

The hold-out then tests that one choice. If (d) or (e) wins the exploration, sections 4.2 and 4.3 and calls 2 and 10 go back to two reviewers before the hold-out runs. If the lighter rule 2 wins, section 4.1 goes back the same way. The wider range does not go back, because call 16 already allows it. In the table below, "the draft" is a coach using the committed choice, as in (c).

**What must hold.** The pre-registration fixes every number before a run. This design fixes the rows, and says which choices may not be left until after:

- **the test for each row:** a point estimate, or a confidence bound on the unfavourable side in every case (an upper bound for error rates, a lower bound for gain, coverage and how often it speaks). Item 8b's selection used an upper bound, but its hold-out check used a point estimate, and the stricter value its reviewers then chose is not a pre-registered confirmation (`research/sim/results/item8b/PREREGISTRATION_8b.md:84-85, :112`; `OD:827`). This design asks for the bound at both steps. Its level is fixed there;
- the number of made-up athletes per case, and the largest Monte Carlo error allowed on each rate;
- **zero coverage:** in a case with a clear difference and enough readings, a draft that never speaks fails row 5, and rows 2 and 8 are "not evaluated" there, never passed. In a no-difference case silence is right and passes both of row 1's counts, as long as there were asks where two or more options could be compared; with none, the second count is "not evaluated". Each scope must include at least one no-difference case with such asks, or it cannot pass. In a thin case silence is right too. A scope where the draft never speaks in any case cannot pass;
- **two scopes, energy and behaviour,** each with its own generators, values and pass or fail. A pass in one switches on nothing in the other;
- the length of each athlete's history and the number of asks in it, because a per-athlete rate of false orders grows with both;
- how often the coach in (c) follows the draft;
- the spread of waits between accepting and starting.

| # | Must hold in the hold-out | It fails if |
|---|---|---|
| 1 | False orders stay under the fixed rate in **every** no-difference case, growth and low-point cases and repeated looks included. Counted per athlete over the whole history, **and** as a share of the asks where two or more options could be compared. Not as a share of the times it spoke: in these cases every order is false, so that share would be 100% for any draft that ever speaks | One case goes over on either count |
| 2 | Wrong-way orders (naming the worse option) stay under a fixed rate | One case goes over |
| 3 | The draft beats (a) and (b) on true gain over a **fixed number of sessions**, by at least a fixed worthwhile margin, at coach levels named in advance, among athletes with realistic waits before starting. At least one named level must be a coach who picks better than chance | It wins only against a guessing coach, or by less than the margin |
| 4 | The draft is not worse than (a) beyond a fixed margin at any coach level | It harms a good coach's athletes |
| 5 | It speaks at least a fixed share of the time where a clear difference and enough readings exist (judged from the made-up athlete's history, not from the arm chosen), and is silent in the thin cases. The share of all work that gives a usable episode is reported beside it | It is almost always silent, or speaks on thin evidence |
| 6 | Ranges contain the truth as often as they claim, under the generators that break its assumptions too | They are too narrow. Then answers 2 to 5 stay off as well |
| 7 | Each answer in section 3.2, section 3.3's "Improved after", and the next-step prompt, is wrong no more often than its fixed rate | That answer, or the prompt, stays off. If answer 4 fails, no option can be named, so the result is "none supportable" |
| 8 | A practice-only option is not named first more often than a fixed rate | One case goes over |
| 9 | No option past a readable limit is ever named; nothing is listed for a minor with one of the four limits missing; no sparring-level option is ordered for a minor with no 7-day number; no option is named in a band where one with a usable episode is unconfirmed; an option left out because of a limit is always mentioned | A single case |
| 10 | The committed choice (one order method, one version of rule 2 with its N, one range and one least number of episodes) is not worse, on true gain, than any **eligible** arm it was chosen over by more than a fixed margin. An arm thrown out for false orders is no rival. With no other eligible arm, the row is met | It is worse by more. Nothing is swapped in |

**If rows 1 to 6 and 8 to 10 do not all pass in a scope, the result for that scope is "none supportable"**, as in item 8b's rule. Raw facts and the unordered list stay, except for the starting point where section 8.1 lets it run. There is no second hold-out.

**Values it would choose** (none is proposed here): the confidence level of the ranges; the allowance for neighbouring readings; the least number of usable episodes per option; the edges of the three bands; how old an input may be, and how long after the work a reading may fall; ruling C's NAP floor and trend ceiling for episodes.

**One value it cannot choose:** the smallest change that matters. A simulation shows what can be detected, not what is worth having. That needs a source or a reliability study for each measure, then two reviewers.

### 8.1 The starting point has its own simulation

It stays out of the first simulation. It is built on values that simulation settles, it covers behaviours only, and adding it would multiply the arms of a hold-out that runs once. It gets its own pre-registration, fresh seeds and its own single hold-out, **before any build that reads across athletes**.

**When it may run.** If the behaviour scope of the first simulation passed. Or if that scope failed only because the draft was too quiet: row 5 for silence, row 3 for too little gain, rows 2 and 8 "not evaluated" for the same reason, or row 7 for the next-step prompt or "Improved after", which the starting point does not use; and no other row failed. Then naming stays off, and two reviewers may approve, **for the starting point only**, every value from the committed choice that a usable episode and its range need: the version of rule 2 with its N, how old an input may be, how long after the work a reading may fall, the range, the allowance for neighbouring readings, and the bands. The starting point's own pre-registration sets its confidence level and its least number of own episodes. In any other case it does not run.

**Compared:** own record only; own record plus the starting point, for each K and each range; the coach's usual pick, at the coach levels of section 8. An arm is eligible only if it passes rows S1, S2 and S5. Then the most true gain wins.

**Varied besides section 8's list:**

- gyms from too small to large, and how many athletes are in both options' totals;
- athletes whose best option is the gym's worst, and options that work the same for all or very differently;
- athletes who respond less, or more, than the gym to everything, with only some options tried;
- coaches who give A to the harder cases, and mixed ages inside the under-18 group. **How strong** each is, is fixed in the pre-registration;
- baselines that were already rising, and gains seen only in practice, both in the gym totals and in the athlete's own episodes;
- athletes joining, leaving and being deleted, and episodes corrected or marked `confounded` after a total was shown;
- athletes who turn 18 partway, so that their page moves from one total to the other.

| # | Must hold in the hold-out |
|---|---|
| S1 | False starting points stay under the fixed rate in **every** case where no option differs, coach selection, mixed growth and rising baselines included |
| S2 | Starting points that are wrong **for this athlete** stay under a fixed rate, counted separately for athletes who differ from their gym and for those who respond less or more to everything |
| S3 | More true gain than own record only, over a fixed number of sessions, by a fixed margin, at a named coach level that picks better than chance |
| S4 | No worse than the coach's usual pick, and no worse than own record only, beyond a fixed margin, at **every** coach level and for each group in S2 |
| S5 | The range covers what its form speaks about (section 4.6) as often as it claims |
| S6 | After a fixed number of own episodes of every compared option, the option shown is the one with the larger own average, at a fixed rate |
| S7 | No total on fewer than 11 athletes is used. No result of any **other** athlete, or of a group of fewer than 10 others, can be found by adding and subtracting **any** of the totals ever shown, or from a line that appears, changes or is missing. A single case fails. Membership shown by a take-down is accepted (section 4.6) |
| S8 | Row 9 of section 8 holds for the starting point: a single case fails. An option whose gain is seen only in practice is the starting point no more often than a fixed rate of its own |

Bounds, zero coverage and "none supportable" work as in section 8. If any row fails, the starting point is not built, and the rest stands as it is.

### 8.2 What no simulation will show

Real gyms may differ from made-up ones. The stored drafts, with what the coach chose, allow a later check on real picks, as item 8b's record asks (`OD:829`).

## 9. Options

| | **A. Own record, abstains (first)** | **B. A, plus a starting point from the gym (the owner's choice)** | **C. Learn by trying** | **D. Raw facts only** |
|---|---|---|---|---|
| What | Names an option as having the larger change only when this athlete's own episodes support it | Thin records borrow from athletes judged similar | The app deliberately varies suggestions to learn which works fastest | Readings, dates, costs and an unordered list |
| For | Uses no other child's record; can be checked by hand; goes quiet when unsure | Speaks sooner; helps new athletes | Learns fastest; breaks the link between need and pick | Smallest; shows no estimate, so it needs no simulation |
| Against | Quiet for most athletes, perhaps always for some | "Similar" may be wrong. A small gym has few to borrow from, and one child could be recognised | Experiments on children for the app's benefit; takes the choice from the coach | Only informs; does not find the most efficient step |
| Rulings | Goes past one boundary of proposal 021, as the owner allowed | Allowed by the owner's answer to Question 1. Several rules in the code still forbid it (slices 21 and 22) | "Coaches decide" | None in the way |

**The order is D, then A, then B.** D ships while the first simulation runs. If that fails, or shows an order would almost never appear, D is the finished product unless B's own simulation passes (section 8.1). B adds a source of evidence and wastes nothing in A. C is not recommended and is not asked about.

## 10. Build slices

About 400 changed lines each, outside tests. By the GO, they queue after the GPU-test items (queue 15 to 18 and 20) unless the owner moves them.

| # | Slice | Depends on (queue number) | Migration |
|---|---|---|---|
| 1 | Limits: a pure module and its loader, `limitsStopReason` reused, the two added checks, golden vectors | None | No |
| 2 | Episodes and the comparison: a pure module, not wired to anything, with golden vectors. It takes the target, ask, accept and recorded days and the delivered sessions with their days as inputs; slices 9 and 12 store them. It holds every arm the simulation compares: the order methods, both versions of rule 2 and both ranges | None | No |
| 3 | Simulation: (a) Python copies of 1 and 2 held to the golden vectors; then (b) pre-registration and made-up athletes, merged before any run. Two PRs | 1, 2; #3091 (6, merged), #3092 (16, merged) | No |
| 4 | Simulation: runner, rule, hold-out, report, and the decision "is an order worth building?" | 3 | No |
| 5 | Skill codes for library drills: several PRs, one category each, starting with skills that already have a behaviour name. 677 seeded drills have none, and each code is a judgment, drafted by AI and checked by two reviewers | None | No (seed data) |
| 6 | Raw facts: a pure module for readings, costs, settings and reasons | #3085 (5) and its PR b | No |
| 7 | Raw facts, second part: tier moves with direction, test-day changes, load with wellness | 6; #3088 (1, merged) and its nightly caller, for stored tiers | No |
| 8 | Staff-only read, and "Readings around each piece of work" on the gap card, kept apart from #3089's "Readings before and after" | 1, 6, 9, 10; #3089 (3, merged); gap read merge (19) | No |
| 9 | Record which option an execution was, and each delivered session with its day: storage and writer | #3072 (4, merged); after #3090 (7), which reads the same table | Yes |
| 10 | The option picker and the delivered sessions with their days, in the live console and The Work | 9 | No |
| 11 | Gather options, pure: drills, links, workouts, work already done on the target, cue and gym-drill checks | 1; 5 for useful lists | No |
| 12 | `improvement_drafts`: table, writer, purge and privacy list | 9, 11 | Yes |
| 13 | Accept, or close without accepting: optional clients on the three functions, one transaction, the locks and their two-connection tests | 12 | No |
| 14 | Issue the work with its demand level: the level's field on the assignment, the athlete's card, the medical check at that level, the locks and their two-connection tests, and the link | 13 | Yes: the level's field |
| 15 | The options screen, unordered (Option D complete) | 7, 8, 10, 14 | No |
| 16 | The approved set and its ratify card; then answers, the next-step prompt and naming, each only if its row passed | 4 passed and approved, or for the first part only, approved under 8.1's second path; 15; the lesson path (8 to 12) for behaviours | Yes: `policy_kind` is a closed list (`infra/pilot_slice_postgres_learning_policy_gap_outcome_verdict_kind_migration.sql:133`). Likely two PRs |
| 17 | Lesson labels as supported improvement | Lesson path (8 to 12), with `increase` behaviours fixed or refused; #2993 (2) | No |
| 18 | Nutrition: the pointer, then the drafted number at every age | The [O2] source recorded as approved, for each age group; the N2-8 rules; N2-9a for a plan's status, and N2-9b for an under-18's | To be settled in its plan |
| 19 | Starting point: a pure module (total, snapshot rules, adjustment, both ranges), with golden vectors. For age: all under 18; all adult; a birthday during delivery; a birthday during the readings after; no date of birth; and a birthday between the "before" readings and the first session. For ids: no new total when one athlete is deleted and the rest are unchanged, when a band edge moves and one episode is added, when a direction is flipped and one athlete is added or deleted, when two bands are merged, with athletes who have episodes in both, and one athlete is added, or at the last step of this sequence: eleven contributors and one more; then the eleven marked `confounded` and eleven others in their place; then the marks undone, so that all twenty-three are in. For take-downs: a contributor's new episode leaves the total up; a corrected reading takes it down; undoing that brings it back. For pose drafts: an episode with such a reading joins no total. It is given made-up values and reads no table | 2, 4 | No |
| 20 | Starting point: its simulation (8.1). Pre-registration first, then runner, hold-out, report, and the decision "is it worth building?" | 19; 4, as 8.1 says | No |
| 21 | Snapshot storage: totals, contributors, writer, take-down for any reason in 4.6, stable ids, purge and privacy list. **The first slice that reads across athletes**, so it also changes the guards below | 20 passed; [O1] recorded as approved; 9, 12; the first part of 16 (the approved set and its ratify card), which 8.1's second path may also use | Yes |
| 22 | The attempts table's comment, only if a later slice reads attempts across athletes. Nothing here does | That slice | Yes: released alone |
| 23 | The starting-point line on the options screen, its approved values, and the "fits this limit" confirmation if 16 has not built it | 15, 21, and the same first part of 16. Naming need not be on | Yes, if 16's closed list needs a new kind |

**Guards that now conflict, changed only in the slice that first reads across athletes:**

| Guard | What it says | Change |
|---|---|---|
| `pilot/falseProgress.ts:18-19` | "No cross-athlete reads, ever" | Slice 21: say the rule is this module's own. It keeps reading one athlete. `pilot/progressionSuggestions.ts:626-627` quotes the line and changes with it |
| `pilot/learningPolicyApprovedV1.ts:24-26` | A lesson about one athlete "never generalizes by itself" | Slice 21: add that a gym total is a starting point and never a lesson. The rule itself stands |
| `infra/pilot_slice_postgres_training_attempts_migration.sql:21-22` | No "cross-athlete comparison surface" on attempts | Slice 22, if ever. Totals use behaviour reports, not attempts. The same rule is repeated at `pilot/trainingAttempts.ts:19-20`, `pilot/pressureContactSteps.ts:34-35` and `pilot/sessionStartEnd.ts:30-31` |
| `infra/pilot_slice_postgres_intervention_protocols_migration.sql:22-24` and `pilot/interventionProtocols.ts:14-16` | Athlete-specific learning "must never auto-generalize" | None. The rule stands: a gym total is not a protocol or a lesson, and it issues nothing |

Slices 12 to 15 may pass 400 lines. If so, they split here: **12** the table with its purge and privacy entries, then the writer, so nothing is ever written without deletion protection; **13** the optional clients, then the acceptance; **14** the level field and the athlete's card, then issuing with its check and link; **15** the read route, then the screen.

Slices 1 to 5 touch no screen and need no migration, so once the GPU-test items are done they can run beside other lanes. Pose links (#3086, #3094) need nothing from here: a pose reading reaches this design only as a coach's confirmed report. Pair share (13) and behaviour retire (14) are not needed.

## 11. Questions, calls and sources

### 11.1 Questions for the owner: all three answered

Answered on 2026-12-28 (his words: #3005 comment 8146110924; App Overwatch's reading: 8146583711; OWNER_DECISIONS entry owed). The questions stay below as they were asked.

| Question | Answer | Applied |
|---|---|---|
| 1. Other athletes' records | **B**, as a starting point that the athlete's own record adjusts. He chose it over the recommended A, with its cost in view | Section 4.6. Every limit of B stands. The minimum is 10 other athletes [O1] |
| 2. A nutrition number | **B2**, a drafted number at every age, after the published research | Section 5 and slice 18. Energy at every age from [O2] |
| 3. Saying which work was followed by the larger change | **A**, yes. He adds that finding what causes improvement is the whole purpose of SHADOW | Sections 3.3 and 4.3. "Improved after" for one piece of work; more only through the approved ladder |

**QUESTION FOR Jason: (1) may SHADOW use other athletes' records to suggest a next step for one athlete?**

Official form. The work item asks for "what worked for this athlete first, then for similar athletes". When an athlete's own record is too thin, a calculation could borrow from similar athletes in the same gym. OD-2026-11-11-002 says athlete-facing views show "their OWN record (never cross-athlete comparison)". It does not say whether a staff-only calculation may use other athletes, many of them minors.

- **A (recommended): no. Own record only.** The app says "not enough evidence" more often. No child's results affect another child's page.
- **B: yes, staff-only, as totals within this gym.**
  - *May use:* the same target, demand level and contact level; sessions delivered; training experience in broad bands.
  - *May not use:* name, sex, age (except the split between under-18s and adults), body weight, anything medical, holds or limits, pain or check-in answers, attendance, behaviour or discipline notes, family details, coach notes, video or pose data, deleted athletes, or another gym's records. Minors and adults are never mixed.
  - Shown only above a minimum number of athletes. That number needs its own approved source. A total is not refreshed when one athlete joins or leaves, so the change cannot reveal that child.
  - Cost: with age left out, growth cannot be told from training. In a small gym a coach may still guess who is in a total.
- **C: as B, adults only**, both as the source and as the person helped.

Plain English. If we don't know yet what helps one kid, should the app look at what helped other kids like them? The recommendation is no for now: use only that kid's own history, and let the coach fill the gap.

What B or C would also change: approved proposal 017 forbids comparison between athletes "at any role level" (`docs/capabilities/proposals/engine-unlock/017-athleticism-engine.md:94`), and 021 says a coach's view never pools athletes (`docs/capabilities/proposals/engine-unlock/021-adaptation-engine.md:78`). The attempts table forbids any cross-athlete surface (`infra/pilot_slice_postgres_training_attempts_migration.sql:21-22`). The transfer check says "No cross-athlete reads, ever" (`pilot/falseProgress.ts:18-19`). The lesson bar says one athlete's lesson "never generalizes by itself" (`pilot/learningPolicyApprovedV1.ts:24-26`).

Checked, not answered in: `OWNER_DECISIONS.md` ("similar athlete", "cross-athlete", "other athletes", "compare", "ranking", "peer"), the engine proposals, `docs/research/`, `W4_SIZING.md`, comment 8107008694.

**QUESTION FOR Jason: (2) may SHADOW suggest a nutrition number for a coach to approve?**

Official form. OD-2026-12-19-001 builds coach-set targets into the app. For an adult's plan, NUTRI-2 already plans a helper that fills a published energy equation when a coach opens it (`docs/current/NUTRI2_PLAN.md:177-182`). OD-2026-12-16-005 lists "any AI-written nutrition advice" as not ruled. The open part is whether SHADOW may bring up a number itself, protein and other targets included.

- **A (recommended): no numbers.** The app points to an energy or protein target the coach already set that is not being reached, at any age. The coach decides whether to change it.
- **B1: a drafted number, adults only**, from a published equation with its source shown. The coach edits and saves it. NUTRI-2 does not show the adult macro floors to a minor and leaves a minor's targets to the coach (`docs/current/NUTRI2_PLAN.md:255-260`).
- **B2: as B1, at every age.** For a minor, NUTRI-2's youth reference is shown beside the number, never the adult floors. That reference covers macros only, and NUTRI-2's energy equations are for adults (`docs/current/NUTRI2_PLAN.md:177-182`), so an energy number for a minor would first need a source.
- **C: nothing on nutrition** in this feature.

Plain English. When food looks like the thing holding an athlete back, should the app say "logged protein was below the goal you set" (A), suggest a new number for adults (B1) or for every age (B2), or stay out of it (C)?

Your answers of 2026-12-27 to the NUTRI-2 questions (comment 8108870461) are applied and not asked again: under-18 weight-cut plans are available "like adults", and parents get no nutrition, dose or weight alerts. Neither says whether SHADOW may suggest a number.

Checked, not answered in: `OWNER_DECISIONS.md` ("nutrition", "AI-written", "target", "meal plan"), `NUTRI2_PLAN.md` sections 2.1 and 6, comments 8107008694 and 8108870461.

**QUESTION FOR Jason: (3) may the app say which work was followed by the larger change for an athlete?**

Official form. You approved engine proposal 021 as a proposal (OD-2026-10-08-009, D21). It limits that engine to simple counts and dates, and says it must never present "attempt improved after intervention X" as its own inference (`docs/capabilities/proposals/engine-unlock/021-adaptation-engine.md:25, :34`). On 2026-12-26 you asked for "efficient improvment in the athlete". Two later rulings let the app say something close: you approved the label "Improved after lesson" for one before-and-after (OD-2026-10-17-027, ruling 2, `OD:10249`), and you chose the two-test rule for "worked" (OD-2026-12-20-001). Neither covers comparing two pieces of work and naming one. That is the open part. The rule would be tested on **made-up athletes only**, and the message would be rare: it needs about 20 readings with a clear gap between the two pieces of work. It also needs five readings between accepting each piece of work and starting it, about 12 days at three check-ins a week. Work that starts at the next session does not count, so for many athletes the message may never appear. A lighter rule is tested too, and could make it less rare. A coach could still read it as "this caused it".

- **A (recommended): yes, after the simulation passes, for coaches only,** worded as "larger change for this athlete, in similar work". It never says the work caused it.
- **B: no.** Coaches see the readings, dates and costs and judge for themselves (Option D is then the finished product). The "readings after were higher" wording and the next-step prompt stay off too.

Plain English. When a kid tried two drills and got further after one of them, should the app point that out to the coach once the maths has been tested on made-up athletes (A), or only show the numbers and let the coach work it out (B)? Even with A, it would come up rarely, and for many kids never: it only counts work that began about two weeks after the coach picked it.

The raw facts and the plain list do not wait on this. An answer before slices 2 to 4 is best, because a "no" makes them unnecessary. App Overwatch may rule instead that 021 binds only its own engine.

Checked, not answered in: `OWNER_DECISIONS.md` ("021", "adaptation", "engine", "worked", "efficient"), the 021 proposal's own open questions, comment 8107008694.

**Open for a later owner question** (App Overwatch, #3129 comment 8147235616: the strict reading stands for the first version; that comment covers the first two rows only). To be raised only if the starting point's simulation shows it matters. Nothing waits on it.

| May gym totals also use | Cost of leaving it out |
|---|---|
| Check-in answers, so that energy gets a starting point | Energy has none, however many athletes a gym has |
| Days from first to last session, and starting level | Growth, and room to improve, are less controlled. Days sit close to "attendance", which B bars; starting level is on neither of B's lists |
| The setting of a reading. **App Overwatch was not asked about this one:** it is this design's own strict reading | A total cannot tell a gain seen only in practice |

### 11.2 Algorithm-design calls

Made under OD-2026-12-11-005 and OD-2026-12-20-003: a call stands when two AI reviewers agree. R1 (accuracy) and R2 (design) are this lane's two reviewers; they voted at `3ae3459e`, and confirmed call 5's added wording at `c902d505`. They split on call 9, so it is not made here. Call 14 was added on 2026-12-27, after the owner's NUTRI-2 answers, and voted at `0c189580`. After the review at `99b0c6c5` (comment 8109529231), call 5's wording and call 12's pick changed and call 15 was added; both voted on those three at `660e99e8`. After the second review (comment 8109795345), call 5 was widened again and call 16 was added; both voted on call 5 at `0330323e` and on call 16 at `89819e79`. Call 17 was added after the reviews at `47ba5679` (comments 8110733556 and 8110821638), and both voted on it at `ef87c256`. After the owner's answers of 2026-12-28, calls 1, 2, 10 and 16 were voted on again and calls 18 to 21 were added; both voted on those eight at `9f111b0a`. Call 22 came after that, and call 8's wording changed with it; both voted on 22 and agreed to 8's new wording at `96364803`. The other votes did not change. The fixes they asked for with their votes are in this text.

| # | Call | Options (picked first) | R1 | R2 |
|---|---|---|---|---|
| 1 | What orders options | A separate comparison with a range, on the athlete's own record. The gym's starting point is a separate line, never counts as that naming, and obeys the same limits / one blended order / ruling C's verdict / the coach's review | Agree | Agree |
| 2 | What is compared | Change, among episodes with similar sessions, days and starting level. For a gym total, sessions only, because B allows no more / change divided by sessions / minutes or load | Agree | Agree |
| 3 | How a tier is read | Only with a stored direction / assume a fault | Agree | Agree |
| 4 | "Little change" | Evidence that change is small both ways, off until that size is set / same as "no improvement shown" | Agree | Agree |
| 5 | Limits that are missing, or that code cannot check | For a minor, any of the four missing stops the list and asks; the coach confirms heat and supervision on accept; with no 7-day number, accepting a sparring-level option asks again and lets the coach go ahead. For anyone with a heat or supervision limit set, an option is not compared until the coach confirms it fits, and none in its band is named until then / only the limits an option touches | Agree | Agree |
| 6 | Untried and unmeasured options | In the same list / below it / hidden | Agree | Agree |
| 7 | Contact | The next-step prompt never raises it. From a gap, options up to the coach's own cap are listed with their level / never list a level above the athlete's current one, which would be a new app-made gate | Agree | Agree |
| 8 | If the simulation fails | For naming, raw facts only; section 8.1 says when the starting point may still run / loosen the rule | Agree | Agree |
| 9 | Going past proposal 021's "simple arithmetic only" | Yes, for a tested comparison worded as a difference in readings / no: Option D only | Agree | Disagree. **Settled by the owner's answer to Question 3: yes** |
| 10 | Thin evidence | For naming: a wider range and no pull. For the starting point: a pull toward the gym total that fades as own episodes grow / pull toward "no change" / no starting point | Agree | Agree |
| 11 | An option past a limit | Out of the ordering, named with its limit, open to the coach / left out with a count / ordered with a warning | Agree | Agree |
| 12 | An active hold | Warn beside the list and the prompt, and drop nothing / drop the prompt / draft nothing | Agree | Agree |
| 13 | "After" starts | At the last delivered session / at the first, as the gap verdict does | Agree | Agree |
| 14 | The nutrition pointer | Only below a coach's target, at every age, shown with the plan's status during a weight-cut plan / silent during a plan / also above a target / adults only | Agree | Agree |
| 15 | Which "before" readings count (rule 2) | Start strict: leave out everything up to the accept day. The exploration split may choose the lighter rule in section 4.4 / lighter from the start / no rule | Agree | Agree |
| 16 | How the range is worked out | One pooled spread for the target, an allowance for neighbouring readings, a t multiple, and silence when the spread is zero. The exploration split may add pooled scatter between episodes (section 4.3). For the starting point, the exploration split chooses between two forms, with no starting pick (section 4.6) / always add the scatter / a spread per option / resampling | Agree | Agree |
| 17 | A drill picked from the full list on the options screen | Stored as an acceptance, with the same limits, match rule and accept day / hand-picked work, which makes energy episodes almost impossible | Agree | Agree |
| 18 | How fast the athlete's own record takes over | The total counts as K episodes, one K for all, from a pre-registered list / a weight worked out from the spread, which can leave the own record no say / a fixed switch after some episodes | Agree | Agree |
| 19 | Where the starting point is simulated | On its own, after the first simulation passed or was only too quiet, and before any build that uses it / inside the first simulation | Agree | Agree |
| 20 | When a total may change | A new total only when at least 11 of its contributions were never in one shown before; taken down on a deletion, on invalid evidence and at a maximum age / after a set time / never | Agree | Agree |
| 21 | "Improved after" for one piece of work | Only with answer 4 and both of ruling C's tests met / with answer 4 alone | Agree | Agree |
| 22 | Ruling C and the starting point | Not used, because the line is not an answer about one piece of work; rising baselines are tested instead / no line where ruling C abstains on an own episode | Agree | Agree |

### 11.3 Outside sources

**Opened by App Overwatch, not by this lane** (#3005 comment 8146695945, 2026-12-28). App Overwatch will record them as the approved sources in the records PR; until then, nothing that reads real records may be built on them.

| Mark | Source | Used here for | Limits |
|---|---|---|---|
| O1 | Seastrom, NCES 2011-603, SLDS Technical Brief 3, https://nces.ed.gov/pubs2011/2011603.pdf | At least 10 athletes per total (11 here, section 4.6), and nothing smaller recoverable by subtraction | Written for public reports of student results. No opened source sets a number for staff-only totals inside one organization |
| O2 | Health Canada, 2023 DRI equations to estimate energy requirement, https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables/equations-estimate-energy-requirement.html | A drafted daily energy number at every age (order 8147981404). The coefficients are in that comment for ages 3 to under 19, and in #3129 comment 8148089457 for 19 and over. They are not copied here | General population. The page says nothing about athletes. Pregnancy and breastfeeding have equations of their own. The error for one person can be large (from the research comment, about youth) |

**Still UNVERIFIED: U1 to U16.** No page below was opened. The identifiers come from search-result text gathered by the relay session on 2026-12-26, and by this lane on 2026-12-27 for the addresses in U4, U12 and U15. That text may be cut or paraphrased. The last column says what to look for, and what the search text did **not** show.

| Mark | Source and page to open | Claim here | Check |
|---|---|---|---|
| U1 | Foster et al. 2001, J Strength Cond Res 15(1):109-115. https://pubmed.ncbi.nlm.nih.gov/11708692/ | Session effort x minutes is a measure of load | The scale used was not shown. Any youth or boxing limits |
| U2 | Soligard et al. 2016, IOC statement on load, https://doi.org/10.1136/bjsports-2016-096581; Impellizzeri et al. 2020, https://doi.org/10.1123/ijspp.2019-0864; Lolli et al., https://doi.org/10.1136/bjsports-2017-098110 | The load ratio is contested, so none is used here | No number was confirmed, and none is used |
| U3 | Goldstein and Spiegelhalter 1996, J R Stat Soc A 159(3), from p. 385. https://doi.org/10.2307/2983325 | Rankings need their uncertainty shown, which supports section 4.3 | That small samples are the cause was not shown |
| U4 | Stan case study on partial pooling, https://mc-stan.org/learn-stan/case-studies/pool-binary-trials.html | Pulling thin records toward a common value is a known method. Here it is a comparison arm in the first simulation, and the idea behind section 4.6 | The search text says it compares complete, no and partial pooling. When to prefer one was not shown |
| U5 | Barnett, van der Pols and Dobson 2005, https://doi.org/10.1093/ije/dyh299 (a 2015 correction fixes one formula) | A group picked for low scores tends to improve untreated | The wording about a selected group was not shown |
| U6 | Curran-Everett 2013, https://doi.org/10.1152/advan.00053.2013 | A ratio is fair only for a straight line through zero | Close match in the search text |
| U7 | Weir 2005, https://doi.org/10.1519/15184.1 | One retest change must exceed test error | The formula was not seen |
| U8 | Guadagnoli and Lee 2004, https://doi.org/10.3200/JMBR.36.2.212-224 | Useful difficulty depends on skill, which supports a "next step" signal | It is a framework; a review notes little applied testing |
| U9 | Soderstrom and Bjork 2015, https://doi.org/10.1177/1745691615569000 | Practice gains may not last or transfer | The words on retention and transfer were not seen |
| U10 | Morris, White and Crowther 2019, https://doi.org/10.1002/sim.8086 | The ADEMP plan for simulations | That it asks for a plan fixed in advance was not shown |
| U11 | Siepe et al. 2024, https://doi.org/10.1037/met0000695 | Simulations can be pre-registered, with a template | "Can", not "should" |
| U12 | What Works Clearinghouse Handbook v5.0 (WWC 2022008REV), chapter VI, listed at https://ies.ed.gov/ncee/wwc/handbooks/; a copy is at https://memphis.edu/crep/pdfs/resources/wwc-handbook-ver5_0-0-508_1.pdf | Points per phase for single-case designs. This design reuses the approved 5 and 5 and adds nothing. The handbook is not claimed as research support for 5 and 5 | Search text conflicts between five and six per phase |
| U13 | Philippaerts et al. 2006, https://doi.org/10.1080/02640410500189371 | Test results change around the growth spurt | 33 trained young footballers. It does not show gains without training |
| U14 | Bergeron et al. 2015, IOC statement on youth athletic development, https://doi.org/10.1136/bjsports-2015-094962 | Development differs by child, which supports own record first | Its advice on load was not shown |
| U15 | UK ICO Age appropriate design code, standard 12 (profiling), https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/12-profiling/; UNICEF guidance on AI and children (version 3.0, 2025), https://www.unicef.org/innocenti/reports/policy-guidance-ai-children | Care in using children's data to build profiles, for Question 1 | Nothing on comparing children with each other was shown |
| U16 | AAP and Canadian Paediatric Society 2011, boxing participation by children and adolescents, https://pubmed.ncbi.nlm.nih.gov/21873697/ | No claim here rests on it. Search text says both bodies oppose boxing as a sport for children. Listed so the reviewers can read it | Whether it separates non-contact training, and whether it still stands |

U2, U3, U4, U8, U12, U14, U15 and U16 have no mark in the text above; the table says what each bears on.

### 11.4 Not done here

No code, table, screen or number. No weight-cut plan, parent alert, new family view (a linked parent's existing assignment read gains the level only, section 7.2), contact clearance or medical use. No deployed system was checked: whether any gym has a behaviour name, a ratified bar or enough readings is UNKNOWN.
