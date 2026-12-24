# SHADOW integration audit, 2026-12-24

Read-only audit of whether the SHADOW algorithm's pieces connect into one working chain on `main` at `efe4f1f4706e310810afb0f3a551118a24cc282f`. It changes no product code, migration, shared helper or switch default.

## 1. Answer

**No. On main it is two chains that never join, and neither one runs end to end in the app.**

- **Track A (what coaches see):** coach reports, the pattern and calibration bars, pattern tiers, the ladder writer, the ladder reader. Through the real routes, with both bars ratified and both switches on, it runs from a first report to a counted `established` ladder snapshot (OBSERVED, section 5). In the app it cannot start or finish: no screen adds a behaviour name (SIA-01), nothing calls the ladder writer (SIA-02), and no screen shows the ladder read (SIA-03).
- **Track B (how the athlete feels):** check-ins and session load, the suggestion rules, a confirmed gap, the gap outcome under the v2 bar. It runs as far as a confirmed gap (OBSERVED, section 5). After that every input the gap outcome needs has no source on main (SIA-08 to SIA-11).
- **The lesson stage** that would follow track A is unreachable. Part is the recorded hold (D2, D5). Part is not: nothing writes the two ledger fields it reads (SIA-05).
- **The join.** Check-ins never reach pattern formation, and a gap outcome never reaches the ladder. The second is the design's rule (`docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md:140`). The two tracks share only the bars table and the ruling C verdict function (SIA-14).

Seventeen findings: 8 HIGH, 4 MEDIUM, 3 LOW, 2 INFO. Four are already being worked in draft PRs #2992, #2993 and #2994.

## 2. How to read this

**Labels.** OBSERVED: read in the code at the commit above, with file and line, or seen in a run named in section 8. INFERRED: reasoned from what was observed. UNVERIFIED: not checked from here. Every row and finding carries one.

**Paths** are from the repository root. `pilot/` stands for `apps/web/src/server/pilot/`, `api/` for `apps/web/app/api/pilot/`, `web/` for `apps/web/`, `infra/` for `infra/azure/`.

**"Nothing calls it"** always means: a text search of the non-test `.ts`, `.tsx` and `.mjs` files under `apps/web` found no other file naming it. That is a search, not proof that nothing does. The same searches now run as tests (`pilot/shadowChainWiring.test.ts`).

**Words used.** A *bar* is the approved set of numbers an evaluator judges by; it is in force only once a gym's organization admin ratifies it. *D1* to *D5* and *D23* are the SHADOW algorithm lane's calls recorded in OD-2026-12-20-004 (`docs/current/OWNER_DECISIONS.md:937-954`). *Ruling C* is OD-2026-12-20-001: a result counts only when both verdict tests agree. *The U5 design* is `docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md`, the "did it work" results screen.

**Severity.** HIGH: a stage cannot run, or its result cannot reach a person, in the app as built. MEDIUM: two pieces disagree, or a link is unproven, and the next build step must settle it. LOW: no effect on a result today. INFO: a fact about the shape, not a defect.

**Not checked (UNVERIFIED throughout):** anything deployed. No database, staging, production or Azure read was made, so whether any bar is ratified anywhere, whether either switch is set on a running app, and which migrations are applied where are all unknown here. No screen was opened in a browser.

## 3. Wiring map

Each stage: what it reads, what it writes, who calls it, its switch and default, and whether the next stage uses its output. All rows OBSERVED unless marked.

### Track A

| Stage | Reads | Writes | Called by | Switch, default | Next stage uses it? |
|---|---|---|---|---|---|
| A1 Behaviour names | request body | `pilot.behaviour_keys` (`createBehaviourKey`, `pilot/behaviourObservations.ts:119`) | `api/coach/behaviour-keys/route.ts:42` (POST). No screen calls the POST; `web/components/BehaviourSampleWindow.tsx:107` only reads the list | none | Yes: a report must name an active key (`infra/pilot_slice_postgres_learning_loop_migration.sql:270-276`). **No screen writes one: SIA-01** |
| A2 Coach reports | the name, the athlete, the session or run, the setting | `pilot.behaviour_observations` (`recordBehaviourObservation`, `pilot/behaviourObservations.ts:496`) | Sampled-window taps: `pilot/behaviourSampleWindows.ts:291`, from `api/coach/behaviour-windows/[windowId]/route.ts:98`, from `BehaviourSampleWindow.tsx:209`. Free-form: `api/coach/behaviour-observations/route.ts:91`, which no screen calls | none | Yes: read whole per behaviour by `readBehaviourReadingsForEvaluation` (`:641`) |
| A3 Learning bars | the approved constants (`pilot/learningPolicyApprovedV1.ts:28, :63, :84`) | `pilot.learning_policies` (`ratifyLearningPolicy`, `pilot/learningPolicies.ts:383`) | `api/admin/learning-policies/route.ts:50`, from `web/app/admin/learning-policies/page.tsx:138` | The ratification is the switch. Default: nothing in force (`learning_loop_migration.sql:11-13`). Organization admin on a Microsoft session only (`route.ts:38, :43`); exact approved values only (`learningPolicies.ts:350-358`) | Yes: `listActiveLearningPolicies` (`:374`) is read by A4 (`pilot/patternStanding.ts:23`) and A6 (`pilot/knowledgeLadderWriter.ts:336`) |
| A4 Pattern formation | bars in force; every live report of the behaviour in the gym | nothing (computed on read) | `evaluatePatternStanding` (`pilot/patternStanding.ts:16`), from `api/coach/behaviour-patterns/route.ts:129`, from `web/components/BehaviourPatternReview.tsx:127` on `web/app/coach/passbook/page.tsx:7` | Pattern bar. None in force: `no_pattern_bar_in_force`, no report read (`pilot/patterns/fromStore.ts:141`) | Yes: A6 runs the same function (`fromStore.ts:148`, `knowledgeLadderWriter.ts:343`). The stored episode is the engine's attempt (`fromStore.ts:76, :82`) |
| A5 Coach calibration | the same reports, every athlete's; the calibration bar | nothing (inside A4) | `assessPairCalibration`, `applyOngoingDoubleCoding` (`pilot/patterns/inference/reliability.ts:399, :526`), from `pilot/patterns/tiers.ts:295-296` | Calibration bar. None in force: no pair is calibrated (`tiers.ts:289, :302`) | Yes: only a calibrated coach's reading counts (`tiers.ts:312, :326`); `established` needs a calibrated group (`tiers.ts:407`) |
| A6 Ladder writer | A4's standing at the end of the last closed gym day (`knowledgeLadderWriter.ts:83`); both bars | `pilot.knowledge_ladder_snapshots`, `pilot.knowledge_ladder_supersessions` (`:180, :223`) | `writePatternSnapshots` (`:435`), from `api/coach/knowledge-ladder/route.ts:57`. **Nothing calls the route: SIA-02** | `PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER`, on only when exactly `true` (`:71`); off is a plain 404 (`route.ts:35`). Set by no workflow and in no template | Yes: A7 reads the rows |
| A7 Ladder reader | snapshots, supersessions, bars in force, the database's D23 function (`infra/pilot_slice_postgres_knowledge_ladder_migration.sql:171`) | nothing | `readKnowledgeLadderStates` (`pilot/knowledgeLadderReader.ts:163`), from `api/shadow/knowledge-projection/route.ts:53` | `PPBF_KNOWLEDGE_LADDER_READER_ENABLED`, on only when exactly `true` (`:40`); `.env.example:187` is `false`, and its note says no deployment sets it (`:182`) | **No on main: SIA-03.** `web/app/knowledge-graph/page.tsx:67` reads `items` only |
| A8 Lessons | a ratified lesson bar; the intervention ledger; A7's `established` | nothing today | `convertLessonBar` (`pilot/lessonPolicyConverter.ts:103`), `readLessonLedgerInputs` (`pilot/lessonLedgerInputs.ts:53`), `evaluateValidatedAthleteLesson` (`pilot/patterns/lessons.ts:369`). **Nothing calls any of them: SIA-04** | Held: no approved policy set (`lessonPolicyConverter.ts:71`); the writer refuses lesson rows (`knowledgeLadderWriter.ts:195`); the reader says `LESSON_BAR_HELD` (`knowledgeLadderReader.ts:140`); the table's own hold (`knowledge_ladder_migration.sql:93`) | No |

### Track B

| Stage | Reads | Writes | Called by | Switch, default | Next stage uses it? |
|---|---|---|---|---|---|
| B1 Check-ins | the athlete's own answers | `pilot.athlete_check_ins`, one row per athlete per gym day (`checkIn`, `pilot/athleteCheckIns.ts:216, :268`) | `api/athlete/check-in/route.ts:198`, athlete only (`:105`), from `web/components/AthleteCheckInPanel.tsx:439` | none | Yes: energy and soreness, by `getWellnessWindows` (`pilot/wellnessTrend.ts:38, :91`). No file under `pilot/patterns/` reads this table |
| B2 Session load | the athlete's rating and minutes | `pilot.sessions` (`upsertSession`, `pilot/entities.ts:267, :445`) | `api/sessions/route.ts:47, :62` | none | Yes: `getWeeklySessionLoads`, `getWeeklyLoadCoverage` (`pilot/weeklySessionLoad.ts:116, :173`) |
| B3 Suggestion rules and board | B1, B2, readiness (`pilot/performanceAnalytics.ts:221`), assignments, losses, open and closed gaps | nothing (computed, never stored: `pilot/progressionSuggestions.ts:33-38`) | `getSuggestionBoard` (`pilot/suggestionBoard.ts:194`), from `api/progression/suggestions/route.ts:36`, from `web/app/coach/progression-intelligence/page.tsx:608` | none | Yes: the coach confirms a card (`page.tsx:623-636`) |
| B4 Confirmed gap | the card the coach sent; the records re-read under a per-athlete lock | `pilot.progression_gaps` (`createProgressionGap`, `pilot/progression.ts:257`) | `api/progression/gaps/route.ts:94-110`: `assertSuggestionStillConfirmable` (`suggestionBoard.ts:245`), then the insert | none | Families and staff read it (`route.ts:17`). The outcome adapter recognizes it (section 5), but **nothing calls the adapter: SIA-11** |
| B5 Gap outcome | the gap's rule and evidence, the evaluation day, the start day, energy readings, a ratified v2 bar | nothing (pure: `pilot/gapOutcome.ts:3`) | `assessGapOutcome` (`gapOutcome.ts:214`). **Nothing calls it** | The v2 bar's ratification, which the app refuses (**SIA-10**). Without it `NO_RATIFIED_V2_BAR` (`gapOutcome.ts:286`) | No. The evaluation day (**SIA-08**) and start day (**SIA-09**) are stored nowhere |
| B6 v2 verdict bar | a stored ratification as `RatifiedGapOutcomeVerdictBar` (`pilot/gapOutcomeVerdictPolicy.ts:91`); the frozen approved set (`pilot/gapOutcomeVerdictApprovedV2.ts:32`) | nothing | `judgeGapOutcome` (`gapOutcomeVerdictPolicy.ts:387`), from `gapOutcome.ts:289` only | Exact approved bar, organization admin, dated on or after the approval, the gap inside the bar's scope (`:334-348`) | Only through B5 |

### Switches and bars in one place

| Switch or bar | Where read | Default | Who can turn it on | Label |
|---|---|---|---|---|
| Pattern bar, calibration bar | `learningPolicies.ts:374` | not in force | organization admin, on `/admin/learning-policies` | OBSERVED |
| Lesson bar (v1) | nowhere (SIA-04) | not in force | the same page offers it today (SIA-07) | OBSERVED |
| Gap-outcome bar (v2) | `gapOutcome.ts:289`, by a caller that does not exist | not in force | nobody: the route refuses the kind (SIA-10) | OBSERVED |
| `PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER` | `knowledgeLadderWriter.ts:71` | off | found in no workflow, `infra/`, `deploy/` or `.env.example` | OBSERVED (search) |
| `PPBF_KNOWLEDGE_LADDER_READER_ENABLED` | `knowledgeLadderReader.ts:40` | off | `.env.example:182-187`: App Overwatch, after the ladder migration | OBSERVED |
| What is set on a running app | | | | UNVERIFIED |

## 4. What was checked and agrees

No break was found in these (OBSERVED by code read; the starred ones also by test, section 5):

- **Gym scope.** Every stage takes the organization from the session, never from the request: `behaviour-patterns/route.ts:130`, `knowledge-ladder/route.ts:58`, `gaps/route.ts:79`, `knowledgeLadderReader.ts:165`.
- **Ids.** The stored episode id is the engine's attempt key and the session key its session (`fromStore.ts:76, :82`)*. The gap's `detected_from` prefix and rule name are read back by one function (`progressionSuggestions.ts:740, :773`; `gapOutcome.ts:219`)*. Rule 7's evidence key `energy_recent_avg` (`progressionSuggestions.ts:483`) is the key the outcome adapter looks for (`gapOutcome.ts:120`)*.
- **Scale and unit.** Check-in energy is a whole number 1 to 5 in the writer (`athleteCheckIns.ts:100-111`), the adapter (`gapOutcome.ts:205-207`) and the bar's scope (`gapOutcomeVerdictApprovedV2.ts:40`)*. One row per gym day, so the adapter's duplicate-day refusal cannot come from the table (`athleteCheckIns.ts:268`).
- **Window.** Rule 7's "this week" is 7 gym days ending today (`wellnessTrend.ts:42`), the same 7 the adapter leaves out of the baseline (`gapOutcome.ts:120, :262-264`)*.
- **Review point.** The pattern read and the ladder writer both use the end of the last gym day that has ended (`behaviour-patterns/route.ts:42-52`, `knowledgeLadderWriter.ts:83-89`)*.
- **D23.** The reader takes "established in context" from the database function (`knowledgeLadderReader.ts:109`); the TypeScript rule for the lesson engine (`lessonPolicyConverter.ts:199`) gives the same word for the snapshot the test wrote*.

## 5. Links proven by the new tests

`pilot/shadowChainIntegration.pg.test.ts` runs on embedded PostgreSQL with the whole schema, one gym, one adult athlete, two coaches and the organization admin, all invented. Only the sign-in is stubbed. All OBSERVED in the runs of section 8.

| Link | What the test does and sees |
|---|---|
| A1 to A2 | A coach adds a name through the route; two coaches file 30 paired reports through the report route (60 rows, 30 moments) |
| A3 gates A4 and A6 | No bar: the pattern read answers `no_pattern_bar_in_force` and the writer writes nothing |
| A3 | The organization admin ratifies through the route (201); a coach is refused (403); changed numbers are refused (400) |
| A5 into A4 | Pattern bar only: every reading is unverified, tier none. Both bars: `established` (8 sessions, 30 chances, 28 shown, 3 settings, 32 days, 2 coaches) |
| A4 to A6 | Writer switch off: 404, nothing written. On: one snapshot, tier `established`, both bars in force, 60 admitted reports, the same review point |
| A6 to A7 | Reader switch off: no `ladder` in the answer. On: staff read the snapshot as counted, no reasons; an athlete is sent no ladder |
| B1, B2 to B3 | Check-ins (today's through the route) and six rated sessions give one card: load up, wellness down, raised on energy (2.83 to 1.5, load 4.0 times usual) |
| B3 to B4 | Confirming through the gaps route files one gap with the rule and its evidence; the rule then goes quiet; a second confirm is refused (409) |
| B4 to the family | The adult athlete reads the load sentence only, no check-in item or value (D6) |
| B4 to B5 | The adapter recognizes the stored gap as rule 7 raised on energy |
| B5 and B6, when fed | With the evaluation day, the start day, the readings and the ratification supplied by the test (main has no source for any of them), the check-in rows give five before and five after, and ruling C runs under the approved 0.96 and 0.9: `improvement_supported` |

That last row shows the stages after the breaks work. It is not a claim that the chain reaches them.

## 6. Breaks

Test names are in section 7.

**SIA-01, HIGH. No screen adds a behaviour name.** OBSERVED: the only non-route file naming `/api/pilot/coach/behaviour-keys` is `web/components/BehaviourSampleWindow.tsx:107`, a read. The same screen says "This gym has no active behaviour name yet, so a window cannot be opened." (`:345`). The table starts empty (`learning_loop_migration.sql:11-13`); no seed file names it (search of `web/seed-data`, `web/scripts`, `infra/`). The ruling is that coaches "pick from the list or add a new name there" (`docs/current/OWNER_DECISIONS.md:10358`). INFERRED: in a gym with no names, no window can be opened, so no report is filed from a screen and track A never starts. Smallest fix: an "add a name" control on the window form that posts `label` and `skillId` to the existing route; the GET already returns the skill codes (`behaviour-keys/route.ts:26`).

**SIA-02, HIGH. Nothing calls the ladder writer, and nothing sets its switch.** OBSERVED: no screen, script or job names `/api/pilot/coach/knowledge-ladder`. `PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER` appears only in the writer, its route, their tests and `apiRouteInventory.json`; not in `.github/`, `infra/`, `deploy/` or `.env.example`. INFERRED: no snapshot is ever written by the app, so the reader and the lesson stage have nothing to read. The docs read for this audit do not say who should call it (UNVERIFIED). Smallest fix: one caller (a control beside the pattern review on the coach passbook, or a scheduled job), and the switch documented in `.env.example` as the reader's is.

**SIA-03, MEDIUM, draft PR #2993. The ladder read reaches no screen.** OBSERVED: `web/app/knowledge-graph/page.tsx:67` reads `items` and never `ladder`. `getShadowKnowledgeProjection` labels every item `Observation` (`pilot/shadowReadModels.ts:1176`), so the page's Pattern, Finding and Validated Lesson columns (`page.tsx:10`) are fed by nothing; the comment at `:1172-1175` says so. OBSERVED: on #2993's head (`b183446`) the page reads the ladder into the Pattern column. INFERRED: after #2993 the Finding column is still fed by nothing, because the ladder has only pattern and lesson rows (`knowledge_ladder_migration.sql:64`). Smallest fix: #2993; then a decision on the Finding column.

**SIA-04, HIGH, held by D2 and D5. The lesson stage is unreachable.** OBSERVED: `APPROVED_LESSON_POLICY_SETS` is empty (`lessonPolicyConverter.ts:71`), so every conversion is refused. Nothing calls `convertLessonBar`, `readLessonLedgerInputs`, `evaluateValidatedAthleteLesson`, `establishedInContextFor`, `isEffectRuleRegression` or `lessonCalibrationPhases`. Seven approved lesson-bar fields have no reader beyond the bar's own shape, the approved constants and the admin page's display: `followUpWeeks`, `regressionAfterConsecutive`, `recheckAfterAbsenceDays`, `requireSameObserversAndTiming`, `delayedProbe.withinDays`, and each label's `demonstrations` and `staggered`. The hold itself is recorded (`OWNER_DECISIONS.md:943, :946`); SIA-05 and SIA-06 are not part of it. Smallest fix: item 15 (an approved and ratified v2 lesson bar with its engine fields), then one evaluator that calls the converter, the ledger reader and the engine.

**SIA-05, HIGH. The ledger never carries the two fields the lesson engine needs.** OBSERVED: `readLessonLedgerInputs` needs `intervention_protocols.behaviour_key` and `intervention_executions.trained_task_context_key` (`pilot/patterns/fromLedger.ts:115-116`). The columns exist (`learning_loop_migration.sql:461-462`). No writer names either: not the protocol inserts (`pilot/interventionProtocols.ts:107, :212`), not the execution inserts or its facts update (`pilot/interventionExecutions.ts:263, :344, :530`). OBSERVED (test): an execution logged, closed and reviewed through those writers reads back with `NO_BEHAVIOUR_KEY` and `NO_TRAINED_TASK_CONTEXT` and no intervention. The ledger does record `trained_context`, a kind of task (`interventionExecutions.ts:27`); the engine needs which task (`pilot/patterns/types.ts:492`). Smallest fix: let the protocol form name a behaviour and the execution name the trained setting in the reports' key shape, and carry both through a revision and a correction.

**SIA-06, MEDIUM. Nothing turns the coach's review into the engine's match state.** OBSERVED: the engine needs `matchState` (`types.ts:540`; `lessons.ts:539-545`). The ledger review holds `hypothesis_result` and `performance_result` and no match state; `fromLedger.ts:22-26` leaves the mapping to "the lesson-bar converter (build item 12)". The converter as built has no such mapping (whole file read). INFERRED: a caller given the ledger's review has nothing to pass as `matchState`. Smallest fix: decide the mapping (a policy choice, not made here) and put it in the converter.

**SIA-07, LOW. D5 says the lesson bar waits; the app puts it in force today.** OBSERVED: `assertApprovedBar` accepts `APPROVED_ATHLETE_LESSON_V1` (`learningPolicies.ts:345`), and the admin page lists it with the other two (`page.tsx:70`). OBSERVED (test): the route answers 201 for it, and the stored row converts to nothing. D5: "the lesson bar waits for D2 and the converter" (`OWNER_DECISIONS.md:946`). INFERRED: a gym admin can put a bar in force that no engine reads, and a later screen that asks "is a lesson bar in force" would be misled. Whether the app should refuse it is not ruled; this audit does not decide it, so it has no expected-failure case. Smallest fix: a ruling; then hide or refuse that one kind until item 15, or record that an early ratification is harmless.

**SIA-08, HIGH, draft PR #2992. A confirmed gap carries no evaluation day.** OBSERVED: the confirm branch stores the client's `detection_data` unchanged (`gaps/route.ts:87, :109`), and the re-check requires it to equal the rule's evidence key for key (`suggestionBoard.ts:216-219`). Without the day the adapter stops at `EVALUATION_DAY_UNKNOWN` (`gapOutcome.ts:246`). The design asks for `detection_data.evaluated_on`, stamped by the server (`SHADOW_U5_DID_IT_WORK_DESIGN.md:169`). OBSERVED (run): with #2992 merged into main the stamp is there and this audit's case flips. Smallest fix: #2992.

**SIA-09, HIGH, draft PR #2994 for storage only. The start day has no storage, no write route and no control.** OBSERVED: `pilot.progression_gaps` has no `delivered_on` column on main; `api/progression/gaps/start-day/route.ts` is not in the tree. Without it the adapter stops at `NOT_DELIVERED` (`gapOutcome.ts:247`). The design: `SHADOW_U5_DID_IT_WORK_DESIGN.md:176-202`. OBSERVED (run): with #2994 merged the column exists. The write route was found in no open PR (file lists of the 11 open PRs that are not dependency bumps, read 2026-12-24). Smallest fix: #2994, then the write route of design 7.3.

**SIA-10, HIGH. The approved v2 gap-outcome bar cannot be put in force in the app.** OBSERVED: `POLICY_KINDS` has three kinds (`learningPolicies.ts:26`); the save refuses any other (`:391-393`). The table admits the fourth since #2988 (`infra/pilot_slice_postgres_learning_policy_gap_outcome_verdict_kind_migration.sql:133`), whose own header says no app path writes it yet (`:22-23`). The admin page has no card for it (`page.tsx:24, :57`). OBSERVED (test): the route answers 400, "kind must be one of: pattern_formation, athlete_lesson, observer_calibration." The bar is in force only after an organization admin ratifies it in the app (`OWNER_DECISIONS.md:833`); until then the adapter answers `NO_RATIFIED_V2_BAR` (`gapOutcome.ts:286`). Smallest fix: admit the kind in the save, checked by `assertApprovedGapOutcomeVerdictBar` (`gapOutcomeVerdictPolicy.ts:161`, which nothing calls), and add the page's card.

**SIA-11, HIGH. Nothing calls the gap outcome.** OBSERVED: `assessGapOutcome` is named only by its own file; there is no results route and no screen. The design names the read, `GET /api/pilot/progression/gap-outcomes` (`SHADOW_U5_DID_IT_WORK_DESIGN.md:146`), as step 5 of 5. Smallest fix: that route and the screen, after SIA-08 to SIA-10.

**SIA-12, MEDIUM. A stored ratification is not the shape the judge accepts.** OBSERVED (test): a v2 row written straight to the bars table is returned by `listActiveLearningPolicies`, and passed on as stored it is refused twice over. The row's `version` is an integer (`learning_loop_migration.sql:356`); the judge wants the bar's version word in `policyVersion` (`gapOutcomeVerdictPolicy.ts:341`). The row's `ratified_at` comes back as a `Date` (only the date type has a parser, `pilot/db.ts:10`) although `LearningPolicyRow` declares a string (`learningPolicies.ts:123`); the judge wants the exact text `toISOString` writes (`gapOutcomeVerdictPolicy.ts:183-187`). Mapped by hand, the same row judges. The row's types also cannot name the fourth kind or its bar (`learningPolicies.ts:117, :119`). Smallest fix: one reader beside the ratification that does this mapping, with a pg test that a bar ratified through the route judges (the lesson design asks the same of its converter, `SHADOW_LESSON_CONVERTER_DESIGN.md:81`).

**SIA-13, LOW, draft PR #2992. Two clocks in the suggestion rules.** OBSERVED: rule 3 judges "overdue" by the database's date (`progressionSuggestions.ts:522`) while the other rules use the gym's day (`performanceAnalytics.ts:155`; `wellnessTrend.ts:78`). The board and the confirm each read the clock on their own (`suggestionBoard.ts:199`; `progressionSuggestions.ts:154`). REPORTED in a code comment: the database servers run in UTC (`athleteCheckIns.ts:155-157`). INFERRED: for the last hours of a gym evening rule 3 can call work due today overdue. Not on the rule 7 path. Not run here: showing it needs the clock moved. Smallest fix: #2992, which passes one instant to every read.

**SIA-14, INFO. Two tracks.** OBSERVED: no file under `pilot/patterns/` reads `athlete_check_ins`; no intervention, ladder or lesson file names a gap (`gap_id`, `progression_gaps`); no progression, suggestion, gap-outcome or check-in file names a behaviour key. The ladder holds pattern and lesson rows only (`knowledge_ladder_migration.sql:64`). The design: "A gap result from this screen is never copied onto a lesson or a ladder rung" (`SHADOW_U5_DID_IT_WORK_DESIGN.md:140`), and D4(a) shares the test, not the lesson rules (`OWNER_DECISIONS.md:945`). No ruling read for this audit asks check-ins to feed patterns. If one chain was the intent, that is a decision to record, not a bug to fix.

**SIA-15, INFO. With no calibrated pair, nothing counts toward any tier.** OBSERVED: a reading counts only when it names a coach who is in a calibrated pair (`tiers.ts:312-314, :326`), and a pair is two coaches who read the same attempt (`reliability.ts:423-441`). INFERRED: in a gym where one coach files reports, every reading stays unverified and even `emerging`, which asks for one coach (`learningPolicyApprovedV1.ts:37`), is out of reach. This is the approved "Not until calibrated" pick (`tiers.ts:26-39`), not a defect; it decides which gyms can ever reach a lesson, since only `established` counts (D23). The one-coach case was not run here.

**SIA-16, MEDIUM, an unproven link. The one door that puts a bar in force has never been exercised with a parsed request body.** OBSERVED: `assertApprovedBar` compares with `isDeepStrictEqual` (`learningPolicies.ts:352, :355`), which compares prototypes. The route's unit test mocks the save (`web/app/api/pilot/admin/learning-policies/route.test.ts:24-26`), and the pg suites call the save directly with the constants. OBSERVED (run): under Jest a body parsed by `request.json()` is made in another realm and the route refuses the approved bar itself, "Only the approved numbers can be put in force"; the same JSON parsed in the test's realm is accepted. INFERRED: a server process has one realm, so the deployed route accepts the page's request. UNVERIFIED: nobody has shown it on a running server. Smallest fix: one signed-in ratification on staging; or make the comparison independent of prototypes, as the v2 policy's own is (`gapOutcomeVerdictPolicy.ts:292-299`).

**SIA-17, LOW. Code cites decisions the decisions file does not hold.** OBSERVED: `OWNER_DECISIONS.md` records the SHADOW algorithm lane's D1 to D5 and D23 to D25 (`:937-954`) and D2's values (`:819`). Code cites the same lane's D6, D7, D8, D21, D22 and D26 (`progressionSuggestions.ts:399, :793`; `suggestionBoard.ts:24`; `gapOutcome.ts:1, :10, :22`). A search of the file for those labels finds only another list's (OD-2026-12-14-003, `:1479`, where D26 is a catalog drill), plus one passing mention of D26 (`:825`). INFERRED: the intent behind the family-wording rule, the confirm re-check, the board order and the "never failed" outcome words cannot be checked against the record. This audit treated those as UNVERIFIED intent and relied on the design doc and the code. Smallest fix: one entry recording those calls.

## 7. Tests for each break

"Today" cases pin what main does. Expected-failure cases (`test.failing`, Jest's name for it) state the fixed behaviour: green while the break stands, red once it is fixed. Each was watched to fail for its stated reason with the marker removed (section 8).

| Break | Database suite (`shadowChainIntegration.pg.test.ts`) | Search suite (`shadowChainWiring.test.ts`) |
|---|---|---|
| SIA-01 | the name route works | today pin + expected failure |
| SIA-02 | the writer works when called | today pin + expected failure |
| SIA-03 | the reader works when called | today pin + expected failure |
| SIA-04 | today (conversion refused) + expected failure (a set is approved) | three today pins + expected failures (callers) |
| SIA-05 | today + expected failure | |
| SIA-06 | none: read only; no design names the mapping | |
| SIA-07 | inside the SIA-04 today case; no expected failure (not ruled) | |
| SIA-08 | today + expected failure | |
| SIA-09 | today + expected failure (the column) | today + expected failure (the write route) |
| SIA-10 | today + expected failure | |
| SIA-11 | the adapter works when fed | today pin + expected failure |
| SIA-12 | one case: refused as stored, judged when mapped | |
| SIA-13 | none: needs the clock moved; #2992 carries its own tests | |
| SIA-14 | one case: the gap track leaves the ladder untouched | |
| SIA-15 | none: the one-coach case was not run | |
| SIA-16 | the note in `call`; every ratification in the suite depends on it | |
| SIA-17 | none: a records finding | |

**When a pair goes red, the break was fixed.** Delete its "today" case and remove `.failing` from the other. Three will flip as soon as the open PRs merge: SIA-08 with #2992, SIA-09's column with #2994, SIA-03 with #2993.

## 8. Runs

All in a cloud container, 2026-12-24, at `efe4f1f` plus this PR's files. Embedded PostgreSQL ran here (`npm ci`, then `npm run test:migrations:learning-policies` passed 3 of 3), although `AGENT_KERNEL.md` says this kind of container cannot run it.

| Run | Result |
|---|---|
| `npm run test:migrations:shadow-chain-integration`, three times | 30 of 30 each time (25 ordinary, 5 expected failures) |
| The same file with `test.failing` changed to `test` (throwaway copy) | exactly the 5 fail: SIA-04 (0 sets), SIA-05 (the two gap codes), SIA-08 (`undefined`), SIA-09 (no column), SIA-10 (400, the kind message) |
| `shadowChainWiring.test.ts` | 17 of 17 (9 ordinary, 8 expected failures); with the marker removed exactly the 8 fail |
| main with #2992 merged (`befed09`), throwaway worktree | the SIA-08 pair goes red, 28 others pass |
| main with #2994 merged (`881fcb8`), throwaway worktree | the SIA-09 pair goes red, 28 others pass |
| Search suite on #2993's head (`b183446`) | the SIA-03 pair goes red, 15 others pass |
| Realm probe (throwaway test) | `request.json()` under Jest: prototype is not `Object.prototype`, `isDeepStrictEqual` false; same JSON parsed locally: true |
| `pgTestCoverage`, `ciClassifierScopeContract`, `migrationRunnerCoverage`, `organizationScope.convention`, `apiRouteInventory.convention` | 84 of 84 |
| `npx tsc --noEmit`, `npx eslint` on the two new files | clean |

Not run: the full `npm test`; any browser; anything deployed.

## 9. What is left, in build order

Checked against `SHADOW_U5_DID_IT_WORK_DESIGN.md` section 10 (track B), `SHADOW_LESSON_CONVERTER_DESIGN.md` sections 5 and 6 (lessons) and OD-2026-12-20-004. "Found in no open PR" means the file lists of the 11 open PRs that are not dependency bumps, read 2026-12-24 (19 were open).

**Track B, to a judged gap outcome (design section 10: "Judged results need all five")**

1. Outcome words and the scoped policy: done, #2983 is main's head commit. OBSERVED.
2. Evaluation-day stamp at confirm: draft #2992. Closes SIA-08 and SIA-13.
3. Start day: storage in draft #2994; then the write route (design 7.3), found in no open PR. Closes SIA-09.
4. Ratification of the gap bar: admit the kind in the save, the page's card, and the reader that maps a stored row for the judge. The migration is done (#2988). Found in no open PR. Closes SIA-10 and SIA-12.
5. The staff-only results read and the screen with the start-day control (design 7.1, sections 3 to 5 and 8). Closes SIA-11.
6. An organization admin ratifies the v2 bar in the app (D5). A person's act.

**Track A, to a ladder a coach can see**

7. A place to add a behaviour name. Closes SIA-01. No design was found for the control (UNVERIFIED).
8. An organization admin ratifies the pattern and calibration bars (D5), and that ratification is seen to work on a running server. Closes SIA-16.
9. A caller for the ladder writer and its switch in the deployment's configuration. Closes SIA-02. Who calls it is undecided in the docs read here.
10. The knowledge page reads the ladder: draft #2993, then the reader switch. Closes SIA-03 except the Finding column.

**Lessons, after the hold lifts**

11. An approved and ratified v2 lesson bar with its engine fields (item 15; converter design section 3 proposes values, none approved). Lifts SIA-04's hold, and with it the writer's refusal, the reader's `LESSON_BAR_HELD` and the table's lesson-hold check.
12. The ledger carries the behaviour and the trained setting. Closes SIA-05.
13. The mapping from the coach's review to a match state. Closes SIA-06.
14. One lesson evaluator that calls the converter, the ledger reader and the engine, takes its pattern state from the ladder (D23), and writes lesson rows; the staff confirmation table (D3). Closes the rest of SIA-04.

**Decisions to record, any time:** SIA-07 (may the v1 lesson bar be ratified early), SIA-14 (two tracks, as designed), SIA-17 (the unrecorded D calls), and what feeds the Finding column.
