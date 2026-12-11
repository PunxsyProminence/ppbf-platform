STATUS: WAITING-FOR-OVERWATCH (plan only, no code yet; waiting for a comment starting "OVERWATCH: GO")

# SHADOW-1, PR c plan: a decision outcome a coach records feeds SHADOW's learning record and the SHADOW metrics

```text
SESSION: SHADOW-1 PR c
MIGRATIONS: NONE (option A below; option C would need one, named there)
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
  - `reviewedHelpfulRate` counts a `match` as helpful.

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

## File allowlist, PR c (all under `apps/web/`)

Source:
- `src/server/pilot/shadowDecisionOutcomes.ts`
- `src/server/pilot/shadowLearningLoop.ts`
- `src/server/pilot/shadowMetrics.ts` (comments only)

Tests:
- `src/server/pilot/shadowDecisionOutcomes.test.ts`
- `src/server/pilot/shadowDecisionOutcomes.pg.test.ts` (CI only)
- `src/server/pilot/shadowLearningLoop.test.ts`
- `src/server/pilot/shadowMetrics.test.ts` (run; changed only if a case needs it)

Read, not changed: `app/api/pilot/shadow/decision-outcomes/route.ts`, `app/api/pilot/shadow/metrics/route.ts`, `app/admin/shadow/page.tsx`, `src/server/pilot/shadowUnlocks.ts`.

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
