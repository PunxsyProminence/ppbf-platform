STATUS: READY-FOR-MERGE-CHECK (CI green on 6c9619b6bf47fede74e56eea33c225926bc575b7; origin/main merged at 780b6e9; see "Merge state" at the end)

# SHADOW-1, PR c plan: a decision outcome a coach records feeds SHADOW's learning record and the SHADOW metrics

```text
SESSION: SHADOW-1 PR c
MIGRATIONS: NONE
STACKED ON: NONE (PR a #2545 merged as 7e16f0d; PR b #2561 merged as 5759126525b3551f64c08c57d29fcf0aa704fe43)
CONTESTED: NONE (open PRs #2574, #2573, #2572, #2571, #2570, #2569, #2568, #2567, #2564, #2479, #2408, #2364 checked with gh api on 2026-12-11: none changes or names a file below)
SCOPE: App Overwatch lane brief SHADOW-1 of 2026-12-10, PR c (17F-F5), from the outside review's training-with-SHADOW round (REVIEW-3P, 2026-12-10)
```

Base: origin/main `426840d`. All paths are under `apps/web/` unless named. OBSERVED means I read it in code at `426840d` (file:line); it was not run unless a test is named.

The ruling this plan builds on. Jason answered it on App Overwatch's card, 2026-12-10; the OWNER_DECISIONS entry is still owed, so it is cited from the brief:
- **17F-F5:** *"A: Feed learning (Recommended)"*. Decision outcomes a coach records feed the SHADOW learning loop and the Scout metrics.

Other rulings checked in `docs/current/OWNER_DECISIONS.md` on `426840d` (searched "decision outcome", "effectiveness", "learning loop", "Feed learning", "unlock", "reviewed outcomes"):
- **The "AI data at deletion" ruling, Q5** (OWNER_DECISIONS.md:11302-11309, *"Keep coaching, delete medical (Recommended)"*): coaching records (film-study proposals, decision outcomes) are kept de-identified. The row this plan writes follows the same rule; see "Deletion" below.
- **The 2026-10-01 entry, item 1** (:16207-16213, *"Go with both recommendations"*): a decision outcome's observation ids may name either observation kind. This plan leaves that check unchanged.
- None of them says how a decision outcome reaches learning or metrics beyond the 17F-F5 answer.

## Finding, confirmed at origin/main 426840d

**17F-F5: a decision outcome reaches nothing but its own list. CONFIRMED.**
- OBSERVED, where an outcome is written: `evaluateDecisionOutcome` (`src/server/pilot/shadowDecisionOutcomes.ts:32-116`). It inserts into `pilot.shadow_decision_outcomes` (`:84-97`) and writes one SHADOW audit entry (`:104-112`).
- OBSERVED, where it is read: `listDecisionOutcomes` (`:118-126`) reads outcomes for one decision. Its only caller is `GET /api/pilot/shadow/decision-outcomes` (`app/api/pilot/shadow/decision-outcomes/route.ts:52`). Nothing else reads the table: a grep of `app/`, `src/` and `scripts/` finds only the de-identification paths.
- OBSERVED, what the learning loop writes: `processLearningSignal` (`src/server/pilot/shadowLearningLoop.ts:64-128`) takes a chat feedback signal only. It needs a positive `feedbackId` and a `messageId` (`:68-71`). Its metrics record is one `pilot.shadow_recommendation_effectiveness` row, built by `effectivenessFor` (`:326-341`) and written by `recordRecommendationEffectiveness` (`src/server/pilot/shadowMetrics.ts:50-122`).
- OBSERVED, what the metrics read: `getGrowthMetrics` (`shadowMetrics.ts:128-227`). It takes the average effectiveness, the reviewed-outcome count and the helpful count from human-reviewed effectiveness rows (`:155-170`).
  - The admin SHADOW page shows these as the "Effectiveness" gauge and the "Reviewed Outcomes" tile (`app/admin/shadow/page.tsx:562-581`, through `app/api/pilot/shadow/metrics/route.ts:160-210`).
  - The platform routes and Omega use `totalInteractions` only (`app/api/pilot/platform/overview/route.ts:88`, `gym-summary/route.ts:62`, `omegaPlatformContext.ts:352`). That figure comes from `shadow_chat_audit`, which this plan does not touch.
- So a coach's recorded judgment of whether a decision worked reaches no metric and no learning record.
- OBSERVED, the tables:
  - `shadow_recommendation_effectiveness` accepts a row with no feedback: `feedback_id bigint null unique` (`infra/azure/pilot_slice_postgres.sql:1069-1083`).
  - `shadow_learning_events` does not: `feedback_id bigint not null` (`:1088-1107`).
  - The unlock counts read `shadow_learning_events` (`src/server/pilot/shadowUnlocks.ts:199-225`), not effectiveness.

## The fix (Q1 below; a GO without an answer is read as A)

**A, no migration.** Each recorded decision outcome also writes one human-reviewed effectiveness row, in the same transaction as the outcome. The SHADOW metrics then count it through their existing reads.

1. `src/server/pilot/shadowLearningLoop.ts`: a new exported `decisionOutcomeEffectiveness(input)`, placed beside `effectivenessFor` (`:326-341`). It builds the `recordRecommendationEffectiveness` input for a decision outcome:
   - `recommendationType: 'coach_decision'`
   - `recommendationId`: the decision id
   - `feedbackId: null`
   - `userId`: the evaluating coach
   - `verificationState: 'human_reviewed'`, `humanReviewRequired: false`: a coach's recorded judgment is a person's review. The decision-outcome comment says *"always a recorded human judgment"* (`shadowDecisionOutcomes.ts:27-31`).
   - The outcome comes from the match state, and the score is the one `recordRecommendationEffectiveness` already gives each outcome (`shadowMetrics.ts:56-62`):

     | match state | outcome | score |
     |---|---|---|
     | `match` | `improved` | 1 |
     | `partial` | `neutral` | 0.5 |
     | `miss` | `degraded` | 0 |
     | `confounded` | `unknown` | null |

     `confounded` means something else changed at the same time, so the comparison supports no conclusion (`patterns/types.ts:518-524`).
2. `src/server/pilot/shadowDecisionOutcomes.ts`, `evaluateDecisionOutcome`, inside its existing transaction:
   - The decision read (`:42-46`) gains `for update`, so two evaluations of one decision queue behind each other.
   - After the outcome insert, the decision's earlier `coach_decision` effectiveness row is removed (`organization_id`, `recommendation_type = 'coach_decision'`, `recommendation_id` = the decision id). Then one row is written through `recordRecommendationEffectiveness(decisionOutcomeEffectiveness(...), client)`.
   - So the latest evaluation of a decision is the one that counts, as one feedback has one row.
   - The outcome rows themselves are all kept, as today, and the audit entry is unchanged.
   - If the effectiveness write fails, the whole outcome is refused and nothing is written, so an outcome is never recorded without being counted.
3. `src/server/pilot/shadowMetrics.ts`: no change to any query. The field comments on `GrowthMetrics` (`:24-48`) are updated to say that reviewed outcomes, average effectiveness and the helpful rate now include coach decision outcomes as well as reviewed chat answers.

**What it reads:** the decision row it already reads, and the decision's earlier `coach_decision` effectiveness row (removed by key).

**What it changes:**
- One effectiveness row per evaluated decision.
- For the gym's admins, through the SHADOW metrics (`/api/pilot/shadow/metrics`, admin and organization admin only, `route.ts:90`):
  - the "Effectiveness" gauge includes decision scores;
  - "Reviewed Outcomes" counts evaluated decisions;
  - `reviewedHelpfulRate` counts a `match` as helpful. The Scout page shows it as "Rated Helpful (Reviewed)" to the same roles (`app/shadow/scout/page.tsx:149-150`, `:375`, `:440`). The caption is unchanged. Named in review; it was missing from this list at GO.

**What it does not change:**
- The unlock state (`shadowUnlocks.ts` reads `shadow_learning_events`, which a decision cannot enter without a migration).
- Remembered facts, Library flags, research requirements, communication style.
- `processLearningSignal` and the chat feedback path.
- The platform and Omega figures (`totalInteractions` only).
- Who may record an outcome (`DECISION_LOOP_ROLES`: coach, organization admin, admin; `decision-outcomes/route.ts:38`, `:69`).
- The observation-id check, the audit entry, and any reader of a minor's record. The new row holds no athlete id, no notes and no observation ids.

**Deletion** (OBSERVED, no change needed):
- A deleted member's effectiveness rows are kept and re-keyed: `account_id` goes to the feedback token and `recommendation_id` is set to null (`scripts/pilot-cleanup-deleted-data.mjs:594-597`, and the de-identify-keys migration).
- So when the evaluating coach is deleted, the decision row loses its account and the decision id. That matches the "AI data at deletion" ruling, Q5: coaching records kept de-identified.
- Edge: after that, a later evaluation of the same decision cannot find the old row, so that decision counts twice. Said here, not fixed.
- **Re-checked in review (after the build): the deleted-coach edge above is not reachable in current code. Kept recorded, as the GO asked.**
  - The re-key (`deidentifyLoginShadowRows`, `scripts/pilot-cleanup-deleted-data.mjs:581-597`) runs only for athlete logins (`:1581`, `:1768`) and for a guardian's own account (`:2197`). An evaluator is always a coach, organization admin or admin (`DECISION_LOOP_ROLES`).
  - If a coach account is deleted, the account trigger deletes that account's effectiveness rows; it does not re-key them (`infra/azure/pilot_slice_postgres_shadow_deidentify_keys_migration.sql:294`). Their outcome rows go by cascade (`…shadow_decision_loop_migration.sql:106`).
  - The double count could only happen if an evaluator's account were de-identified as an athlete login or guardian. No such path was found.
- **Edge found in review: a decision that goes away leaves its row counting.** Said here, not fixed (the cleanup script and the triggers are outside this PR's allowlist).
  - When the athlete is purged, the trigger deletes their decisions (`…shadow_deidentify_keys_migration.sql:331-332`), and the outcomes follow by cascade (`…shadow_decision_loop_migration.sql:102`). When the deciding coach's account is deleted, the decision goes by cascade (`:61`).
  - Nothing removes or re-keys the decision's `coach_decision` row. Its `recommendation_id` still holds the deleted decision's id, and it keeps counting in the 30-day (default) metrics window (`shadowMetrics.ts:134`).
  - It carries no athlete data. The same decision id already stays in `shadow_audit_entries` after the purge. No reader returns `recommendation_id`: `getGrowthMetrics` returns organization totals only.
  - This differs from chat rows, whose `recommendation_id` the purge nulls (`pilot-cleanup-deleted-data.mjs:595-597`). It fits the "AI data at deletion" Q5 ruling: coaching records are kept.
  - The other way round: if coach B's later evaluation replaced coach A's row and B's account is then deleted, the decision keeps its outcomes but has no row. That needs a coach account delete, which no app path does today (the only app hard-delete of an account is the guardian's, `pilot-cleanup-deleted-data.mjs:2218`).

## File allowlist, PR c (all under `apps/web/`)

Source:
- `src/server/pilot/shadowDecisionOutcomes.ts`
- `src/server/pilot/shadowLearningLoop.ts`
- `src/server/pilot/shadowMetrics.ts` (comments only at GO; the `reviewed_outcomes` filter added by Q2 A, comment 7608930346)
- `app/api/pilot/shadow/decision-outcomes/route.ts` (added by Overwatch, comment 7608930346: the POST's readiness list)
- `src/server/pilot/apiRouteInventory.json` (added by Overwatch, comment 7608930346: the route's two notes; a shared add-a-line file, so origin/main is merged in before READY)

Tests:
- `src/server/pilot/shadowDecisionOutcomes.test.ts`
- `src/server/pilot/shadowDecisionOutcomes.pg.test.ts` (CI only)
- `src/server/pilot/shadowLearningLoop.test.ts`
- `src/server/pilot/shadowMetrics.test.ts` (run; not changed)
- `app/api/pilot/shadow/decision-outcomes/route.test.ts` (new; the route's own test file)

Read, not changed: `app/api/pilot/shadow/metrics/route.ts`, `app/admin/shadow/page.tsx`, `src/server/pilot/shadowUnlocks.ts`.

Plus this plan file, `docs/current/SHADOW1_PLAN_C.md`.

## Named test (pass/fail) and negative control

```bash
cd apps/web && npx jest src/server/pilot/shadowDecisionOutcomes.test.ts src/server/pilot/shadowLearningLoop.test.ts src/server/pilot/shadowMetrics.test.ts app/api/pilot/shadow/metrics app/api/pilot/shadow/decision-outcomes
```

Plus, in CI, `shadowDecisionOutcomes.pg.test.ts`.

New cases:
- **Unit, the mapping:** match, partial, miss and confounded map to improved/1, neutral/0.5, degraded/0 and unknown/null; the row is human-reviewed, typed `coach_decision`, keyed by the decision, with no feedback.
- **Unit, recording an outcome:**
  - The outcome write locks the decision, removes the decision's earlier row, and writes one row on the same transaction client.
  - A failed effectiveness write fails the outcome.
  - A refused observation id writes no effectiveness row.
- **pg (CI):**
  - An evaluated decision makes `getGrowthMetrics` report one reviewed outcome with its score.
  - A second evaluation of the same decision still reports one, with the newer score.
  - Another organization's metrics are unchanged.

Negative control: the new cases run against origin/main's source files (tests from the branch, source from `426840d`), and each failing case is recorded in this PR.

Baseline at `426840d`: `shadowDecisionOutcomes`, `shadowLearningLoop`, `shadowMetrics` and the metrics route test files: 4 suites, 59 tests passed (run 2026-12-11 in this container).

Also before READY: `npm run typecheck`, eslint on the changed files, and CI. The full `npm test` is not run here (it is OOM-killed in this sandbox, per AGENT_KERNEL.md).

## Size

About 45 changed lines outside tests: shadowDecisionOutcomes ~20, shadowLearningLoop ~20, shadowMetrics comments ~5. Tests about 150.

## Review

Before READY, two fresh-context reviewer subagents review the diff:
- One checks the fix against the finding and its edge cases.
- One checks, across roles and organizations, that no role, gate, reader, consent rule or audit row changed meaning.

## Questions

QUESTION FOR App Overwatch: Q1. For 17F-F5, how far should "feed learning" go?
- **A (recommended): the learning record and the metrics, no migration.** Each recorded outcome writes one human-reviewed effectiveness row (latest evaluation per decision). The admin SHADOW page's Effectiveness and Reviewed Outcomes then include coach decisions. Unlock state, remembered facts, Library flags and research requirements stay driven by chat feedback only. About 45 lines.
- B: A, but the metrics keep chat answers and decisions apart. The existing figures stay chat-only, and new decision figures (count and match rate) are added. This needs `app/api/pilot/shadow/metrics/route.ts` and `app/admin/shadow/page.tsx` in the allowlist (about 40 more lines, new tile wording).
- C: A, plus decisions count toward SHADOW's unlocks. A migration, `infra/azure/pilot_slice_postgres_shadow_decision_learning_migration.sql`, would make `shadow_learning_events.feedback_id` nullable and add a decision-outcome key with its own unique index. It would come with a runner that pins `set local search_path to pg_catalog` before its readiness read. That changes when SHADOW features unlock for a gym (a gate change), so it would also need its own ruling.
- Plain English: when a coach records whether a decision worked, A makes it count in SHADOW's effectiveness numbers on the admin page; B shows it as its own number; C also lets it help unlock SHADOW features.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (the searches above; the "AI data at deletion" Q5 entry at :11302; the 2026-10-01 entry at :16207), this brief, and this PR's comments (none yet).

A GO without an answer to Q1 is read as A.

## As built (after OVERWATCH: GO, issuecomment-7608406823, Q1 A)

Commit `8385e7cc0c83c3ac80a8ded8396d2ab0a6deeed6`, the review follow-up `25dad59acf398194d117457c811ddca5a1783e5a`, and the Q2 A commit, merged with origin/main as `45b660e1427972c0abfb031119248c861ae33e41` and again as `780b6e9ae8eb94aa2f3711238fad6fc6758cb583` (four main commits, none touching this PR's files or a shared add-a-line file). Built as planned, plus what Overwatch added:
- `src/server/pilot/shadowLearningLoop.ts`: `COACH_DECISION_RECOMMENDATION_TYPE` and `decisionOutcomeEffectiveness`. These are the mapping above and a pure function: no query, no learning event, no unlock read.
- `src/server/pilot/shadowDecisionOutcomes.ts`, `evaluateDecisionOutcome`, inside its transaction:
  - the decision read ends in `for update`;
  - after the outcome insert, it deletes the decision's earlier `coach_decision` row (keyed by organization, type and decision id) and writes one row through `recordRecommendationEffectiveness(..., client)`;
  - then the audit entry is written, unchanged.
- `src/server/pilot/shadowMetrics.ts`: the comments, and (Q2 A) `reviewed_outcomes` counts only human-reviewed rows with a score (`AND effectiveness_score IS NOT NULL`). A `confounded` decision keeps its unscored row but reaches no figure. Every chat row has a score (`shadowLearningLoop.ts:1030-1041`), so chat figures do not move.
- `app/api/pilot/shadow/decision-outcomes/route.ts` (Overwatch): the POST's readiness check now names `shadow_recommendation_effectiveness`, through `WRITE_REQUIRED_TABLES` (`:91`). The GET reads outcomes only and keeps `REQUIRED_TABLES`, so the read gains no readiness refusal. Roles and the per-athlete check are unchanged.
- `src/server/pilot/apiRouteInventory.json` (Overwatch): the POST note says it also writes the decision's one effectiveness row and names the readiness table. Both entries' line cites are updated for the four new lines. No gate, role or `writes` flag changed.
- No migration, no new route, no role, no gate. No other file.

Size: 105 changed lines outside tests (shadowDecisionOutcomes.ts 31, shadowLearningLoop.ts 49, shadowMetrics.ts 15, decision-outcomes route.ts 6, apiRouteInventory.json 4).

Runs (2026-12-11, this container):
- At `45b660e` and again at `780b6e9` (after each merge of origin/main), one run each, same result: the named test, plus the pg suite, the new route test and the inventory's own tests (`apiRouteInventory.convention.test.ts`, `routeGateWalk.test.ts`): 8 suites, 148 passed.
  - In it, the named test's unit suites: 73 passed (baseline 59). The decision-outcomes route test: 10 (new). `shadowDecisionOutcomes.pg.test.ts`: 19 (16 at GO, two added in review, one for Q2 A).
- `npm run typecheck` clean; eslint on the changed files clean.

Negative controls:
- **The new cases against `426840d`'s source.** Tests from the branch, source files `shadowDecisionOutcomes.ts`, `shadowLearningLoop.ts` and `shadowMetrics.ts` from `426840d`: 16 of 60 cases failed.
  - `shadowDecisionOutcomes.test.ts` failed 8: the existing "records the outcome" case (it now expects the lock, delete and insert), the order case, the four mappings, "no athlete id, notes or observation ids", and "a failed effectiveness write refuses the outcome".
  - `shadowLearningLoop.test.ts` failed 5: the four mappings and "pure mapping" (`decisionOutcomeEffectiveness` does not exist at base).
  - `shadowDecisionOutcomes.pg.test.ts` failed 3: the positive control (it now checks for one effectiveness row), "one human-reviewed row per decision", and "another organization's evaluation".
  - Every refusal case still passed, as it should: at base nothing is written on refusal either.
- **The lock case with `for update` removed from the decision read** (the review follow-up's concurrency case): it failed 3 of 3 runs, "Expected length: 1, Received length: 2". With the lock it passed every run (3 of 3).
- **The Q2 A pg case against `shadowMetrics.ts` without the filter** (the file as committed in `8385e7c`): it failed on the `reviewedOutcomes`, `avgEffectiveness`, `reviewedHelpfulRate` match.
- **The route test against `route.ts` without `WRITE_REQUIRED_TABLES`** (as committed in `8385e7c`): 1 of 10 failed, the POST readiness case. The GET, refusal and role cases pass both ways, as guards.

## Review (two fresh-context reviewers, on `8385e7c`)

**Reviewer 1: the fix against the finding and its edge cases.** No blocking finding.
- Checked and correct:
  - one row on every success, none on any refusal;
  - the lock is in the same transaction and serializes evaluations (READ COMMITTED: the waiter's delete sees the committed row);
  - the transaction client is passed through;
  - `ON CONFLICT (feedback_id)` with a null `feedback_id` never fires;
  - the DDL admits every value written;
  - the delete cannot reach chat rows, feedback-keyed rows or another organization;
  - `getGrowthMetrics` is the only reader of meaning.
- Answers:
  - **S1, `confounded` counts as a reviewed outcome with no score: confirmed. Asked as Q2 below**, because every fix changes something the GO approved.
    - Every chat row has a number score (`outcomeToScore`, `shadowLearningLoop.ts:1030-1041`), so this is the first human-reviewed row with a null score.
    - `reviewed_outcomes` is `COUNT(*)` (`shadowMetrics.ts:168-172`) and is the helpful-rate denominator (`:228`). `AVG` skips nulls (`:159-163`).
  - **S2, the Deletion section: confirmed and corrected** (see "Deletion" above). The deleted-coach edge is kept recorded and marked not reachable; the athlete-purge edge is added.
  - **N1, which evaluation counts follows lock order, not `evaluated_at`: confirmed, recorded, not fixed.**
    - `evaluated_at` defaults to `now()`, the transaction's start (`…shadow_decision_loop_migration.sql:107`).
    - If two evaluations of one decision start within one round-trip of each other, the list can show the other one as latest.
    - Fixing it would change how an outcome row's time is set, which the plan does not name.
  - **N2, no test of the lock under real concurrency: fixed.**
    - New pg case: a separate client holds a SHARE lock on the effectiveness table, so both evaluations are certain to overlap at their delete. Exactly one row is left.
    - Negative control above.
  - **N3, rollback proven only with a mocked transaction: fixed.**
    - New pg case: a test-only NOT VALID check constraint makes the effectiveness insert fail. The outcome, the audit entry and the row are all absent. The constraint is dropped in `finally`, and a later evaluation succeeds.
  - **N4, the route's `REQUIRED_TABLES` omits the effectiveness table: confirmed; fixed after Overwatch added the route to the allowlist** (comment 7608930346; the POST only, see As built). Original answer:
    - `app/api/pilot/shadow/decision-outcomes/route.ts:16` is outside the allowlist.
    - The table is in the base schema (`infra/azure/pilot_slice_postgres.sql:1069`), so in practice the missing table would only turn a readiness refusal into a 500. A follow-up for Overwatch if wanted.
  - **N5, wording: confirmed.**
    - The Scout page is now named in "What it changes".
    - Mixing chat and decision rows in one figure is what Q1 A chose (B, which kept them apart, was not taken). The captions are outside the allowlist.
    - The two score scales differ: a decision `miss` is 0, a chat thumbs-down is 0.1. Recorded.
  - **N6, `for update` is stronger than needed: kept.**
    - The GO names `for update`, and the transaction is short.
    - `for no key update` would also serialize evaluations without blocking inserts that reference the decision by foreign key. It can be swapped if Overwatch prefers.

**Reviewer 2: no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations.** No blocking finding.
- Checked:
  - **Caller and gates unchanged.** One caller, `decision-outcomes/route.ts`: `requirePrincipal`, `requireRole(DECISION_LOOP_ROLES)`, `assertActorCanAccessDecision`.
  - **Readers.** `getGrowthMetrics` is the only reader, and returns organization totals only. The metrics route allows admin and organization admin, own organization (`metrics/route.ts:90`). The platform routes and Omega pass only `totalInteractions`.
  - **The row.** No athlete id, note or observation id.
  - **The audit entry.** Same content. Written in the same cases, except that a failed effectiveness write now rolls back the outcome with it.
  - **Nothing else triggered.** No learning event, unlock, fact or Library flag.
  - **No consent or playback code is on this path.**
- Answers:
  - **Finding 1, deletion edges: same as reviewer 1's S2. Corrected above.**
  - **Finding 2, what the figures mean shifted: confirmed.** The audience is unchanged. It is the effect Q1 A chose: the admin page and Scout figures include coach decisions. Q2 below covers the one part Q1 did not settle, `confounded`.
  - **Finding 3, `REQUIRED_TABLES`: as N4 above.**
  - **Finding 4, `for no key update`: as N6 above.**
  - **Finding 5, `src/server/pilot/apiRouteInventory.json:14425` still says "Writes an outcome row": confirmed; fixed after Overwatch added the file to the allowlist** (comment 7608930346). Original answer:
    - It is a shared add-a-line file outside this PR's allowlist.
    - No gate, role or writes flag changes, only the note text and the line cite (`~:51-65`, now `:56-87`). A follow-up for Overwatch if wanted.
  - **`privacyTiers.ts`:** neither table is registered, and the new row has no athlete column and no minor-facing reader, so nothing is needed.

## Question raised in review

**Answered: A** (OVERWATCH, comment 7608930346, 2026-12-11 03:38Z): keep the confounded row; `reviewed_outcomes` counts only scored rows, with a pg case; the query change in `shadowMetrics.ts` is allowed. Built as above.

QUESTION FOR App Overwatch: Q2. What should a coach's `confounded` evaluation count as in the SHADOW metrics?
- Built today, as planned:
  - A `confounded` decision writes a human-reviewed row with outcome `unknown` and no score.
  - It counts in "Reviewed Outcomes" and in the helpful-rate denominator, but not in the "Effectiveness" average.
  - Example: with two confounded decisions and nothing else in 30 days, the admin page shows "No reviewed outcomes yet" on the Effectiveness gauge beside "Reviewed Outcomes: 2". "Rated Helpful (Reviewed)" reads 0%.
  - Example: one helpful chat answer and three confounded decisions read 25% instead of 100%.
- **A (recommended): keep the row and count only scored rows as reviewed outcomes.**
  - `getGrowthMetrics`' `reviewed_outcomes` count gains `and effectiveness_score is not null` (`shadowMetrics.ts:168-172`), with a pg case.
  - A confounded decision stays in the learning record, one row per decision as the GO says, but reaches no figure. That matches "the comparison supports no conclusion" (`patterns/types.ts:518-524`).
  - Chat figures do not move, because every chat row has a score.
  - About 2 lines. It is a query change in `shadowMetrics.ts`, which is in the allowlist, but the plan said comments only.
- B: a `confounded` evaluation writes no row, and removes the decision's earlier row.
  - The metrics read the same as A, with no query change.
  - The rule becomes "one row per decision with a conclusion", and the coach's confounded judgment is not in the learning record.
  - About 10 lines in `shadowDecisionOutcomes.ts`.
- C: keep it as built and record it. A confounded decision is a reviewed outcome that was not helpful, and the gauge and tile can disagree as above.
- Plain English: when a coach says "something else changed too, so we can't tell", should that count as a checked result on the admin and Scout pages? A and B: no, it is left out of the numbers (A still keeps the note). C: yes, and it pulls the helpful rate down.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "confounded", "reviewed outcomes", "helpful rate", "reviewedHelpful", "Rated Helpful": no match), the 17F-F5 ruling as cited in the brief, the GO comment issuecomment-7608406823 (it sets one row per decision but says nothing about `confounded`), and this PR's comments.

## Evidence

At `780b6e9ae8eb94aa2f3711238fad6fc6758cb583` (2026-12-11, this container; the second merge of origin/main, after `45b660e` gave the same result):

```bash
cd apps/web && npx jest src/server/pilot/shadowDecisionOutcomes.test.ts src/server/pilot/shadowLearningLoop.test.ts src/server/pilot/shadowMetrics.test.ts app/api/pilot/shadow/metrics app/api/pilot/shadow/decision-outcomes src/server/pilot/apiRouteInventory.convention.test.ts src/server/pilot/routeGateWalk.test.ts src/server/pilot/shadowDecisionOutcomes.pg.test.ts
```

Result: 8 suites, 148 passed. `npm run typecheck` and eslint on the changed files: clean. Negative controls: see "As built".

## Evidence applicability

### EVIDENCE APPLICABILITY - 17F-F5, a recorded decision outcome feeds the learning record and the SHADOW metrics

- CLAIM: Each decision outcome a coach records also writes, in the same transaction and with the decision row locked, the decision's one human-reviewed `coach_decision` row in `pilot.shadow_recommendation_effectiveness` (match improved/1, partial neutral/0.5, miss degraded/0, confounded unknown/no score), replacing its earlier row. `getGrowthMetrics` then counts the latest evaluation once, in its own organization only. A refused outcome writes no row. A failed row write refuses the outcome, and the outcome row and audit entry roll back. Two evaluations of one decision at the same time leave one row. A confounded row reaches no figure, and scored rows count as before.
- PROPERTY: the effectiveness rows per decision after one, two, concurrent and failing evaluations; `getGrowthMetrics`' reviewedOutcomes, avgEffectiveness and reviewedHelpfulRate per organization; the outcome and audit counts after a refusal or failure; the mapping's output; the statements run and the client they run on.
- INSTRUMENT: jest: `shadowDecisionOutcomes.pg.test.ts` (19 cases, 5 new for 17F-F5 plus the stored-count check on every refusal case); `shadowDecisionOutcomes.test.ts` (9 new); `shadowLearningLoop.test.ts` (5 new).
- SUBJECT: 780b6e9ae8eb94aa2f3711238fad6fc6758cb583, embedded PostgreSQL in the build container for the pg suite
- EXECUTION PATH: the shipped `evaluateDecisionOutcome`, `recordRecommendationEffectiveness` and `getGrowthMetrics` against embedded PostgreSQL with the base schema and SHADOW runtime migrations applied. The concurrency case is held open by a second client's SHARE lock on the effectiveness table. The failure case uses a test-only NOT VALID check constraint, dropped in `finally`. The unit suites use the real functions with `db` mocked.
- POSITIVE CONTROL: the existing observation-id cases (accepted ids from both tables, empty array, the cap) still pass, and now also show one row per accepted outcome.
- NEGATIVE CONTROL: against `426840d`'s source, 16 of 60 cases fail; with `for update` removed, the concurrency case fails 3 of 3 (two rows); without the Q2 A filter, the confounded case fails. All source files restored and diffed against HEAD.
- EVIDENCE LEVEL: REAL_DATABASE
- BLIND SPOTS: Embedded PostgreSQL, not the deployed database; nothing run against staging or production. The admin and Scout pages that render these figures were not opened (no browser run; their labels are unchanged). The athlete-purge edge (a deleted decision's row keeps counting in the window) is recorded, not tested. Which of two near-simultaneous evaluations is listed latest by `evaluated_at` can differ from the one counted (recorded, N1).
- VERDICT: APPLICABLE

### EVIDENCE APPLICABILITY - the decision-outcomes POST's readiness check names the table it now writes

- CLAIM: POST /api/pilot/shadow/decision-outcomes checks readiness for `shadow_decision_outcomes`, `shadow_decisions`, `shadow_audit_entries` and `shadow_recommendation_effectiveness` before any decision read or write. The GET still checks only the first three. Coach, organization admin and admin may still record an outcome. Athlete, parent, board and platform owner are still refused with 403 before readiness or any write.
- PROPERTY: the `requiredTables` argument per method, the response status per role, and whether the decision read and the outcome write ran.
- INSTRUMENT: jest: `app/api/pilot/shadow/decision-outcomes/route.test.ts` (new, 10 cases); `apiRouteInventory.convention.test.ts` and `routeGateWalk.test.ts` for the inventory entries.
- SUBJECT: 780b6e9ae8eb94aa2f3711238fad6fc6758cb583
- EXECUTION PATH: the real route handlers with the real `requireRole` and `DECISION_LOOP_ROLES`; `requirePrincipal`, readiness, the decision lookup, `assertActorCanAccessAthlete` and the outcome functions mocked.
- POSITIVE CONTROL: the role cases admit the three decision-loop roles; the inventory tests pass on the updated notes.
- NEGATIVE CONTROL: against `route.ts` as committed in `8385e7c`, the POST readiness case fails (1 of 10).
- EVIDENCE LEVEL: UNIT
- BLIND SPOTS: Readiness itself (`assertShadowRuntimeReadiness`) is mocked, so a real missing-table refusal is not run here. Not run against a deployed environment.
- VERDICT: APPLICABLE


## Merge state

- CI on `6c9619b6bf47fede74e56eea33c225926bc575b7`: every check green (classify, static, unit, e2e, pg 1-8, validate, declaration, verify). An earlier run on `6d9534d` failed only on runner timeouts (classify hung after its steps finished; unit hit its 30-minute limit after 1500 suites passed, none failed). Both passed on this run with no code change.
- origin/main was merged in at `780b6e9ae8eb94aa2f3711238fad6fc6758cb583` (and before that at `45b660e`), as the shared-file rule asks.
- Since then main moved 4 commits, to `43977dc55b385aa6eb124f2b5d191e00fe664e82`. None of them touches this PR's files or a shared add-a-line file (package.json, apply-migrations.yml, apiRouteInventory.json, migrationDispatchCoverage.test.ts, privacyTiers.ts, privacyTiers.test.ts), and `git merge-tree` against it is clean. Not merged again, to avoid restarting CI for unrelated changes. Say if you want it merged before your check.
- Review findings: all fixed or answered (see "Review"). Q1 A and Q2 A built. No migration, no new route, no role or gate change.
