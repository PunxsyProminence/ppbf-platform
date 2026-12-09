STATUS: WAITING-FOR-OVERWATCH

# RECOVER-1 plan: after a missed attempt, the next attempt and how long it took to make one again (CAP-G-018, CAP-G-019)

```text
SESSION: RECOVER-1 (claude/eager-lamport-7v9tln)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (files checked against open PRs #2479, #2408, #2364 on 2026-12-09; FATIGUE-1 and BARRIER-1 had no PR open then)
SCOPE: CAP-G-019 "Recovery time after failure" (NOT BUILT) and CAP-G-018 "Failure-to-next-attempt linkage" (PARTLY), lane RECOVER-1 started by App Overwatch on 2026-12-09 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing")
```

Plan only. Nothing is built until a comment starting `OVERWATCH: GO`.
Labels: OBSERVED (read in a file at `main` `a448f67`, file:line given), INFERRED, UNVERIFIED.

## 1. What exists already (OBSERVED)

**The record.** `pilot.training_attempts`: one row per attempt with `metric_kind`, `context_type`,
`context_id`, `direction`, `target_value`, `achieved_value`, `made`, `attempted_at`
(`infra/azure/pilot_slice_postgres_training_attempts_migration.sql:27-52`). The table forces "a verdict
iff a target": `check ((target_value is null) = (made is null))` (`:50-51`). `made` is computed by the
server, never sent by a caller (`apps/web/src/server/pilot/trainingAttempts.ts:173-181`, `:228-229`).

**One writer, and direction is fixed per metric.** The only insert into the table is `recordAttempt`
(`trainingAttempts.ts:232`; grep over `src`, `app`, `scripts`); its only caller is the attempts POST
route (`app/api/pilot/training-attempts/route.ts:108`), which sends no direction, so every row's
direction is `DEFAULT_DIRECTION[metric_kind]` (`trainingAttempts.ts:83-90`, `:228`): times `at_most`,
everything else `at_least`.

**Reviews and partial marks change the verdict downstream reads.** A coach review (BASE-06) is a side
row; `pilot.v_training_attempts_effective` gives `effective_made`: the source verdict, the
server-computed corrected verdict, or NULL while disputed (abstain)
(`infra/azure/pilot_slice_postgres_training_attempt_reviews_migration.sql:130-189`). A partly-done mark
(FAIL-1, CAP-G-002) is a side row in `pilot.training_attempt_partials`; by ruling it counts as
**neither a make nor a miss** (OVERWATCH on #2495, Q2 A; `src/server/pilot/falseProgress.ts:104-107`).
Both are already on every row the attempts GET returns (`trainingAttempts.ts:127-145`:
`effective_made`, `effective_target_value`, `effective_achieved_value`, `partial_held`).

**What CONFIRM-XW found and what is still missing.** A coach can link attempts as evidence to an
intervention execution with roles baseline/during/immediate_post
(`src/server/pilot/interventionEvidence.ts:39-46`; `app/coach/intervention-review/page.tsx`). Nothing
links a missed attempt to the next attempt at the same thing, and nothing measures recovery
(`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:66-67`). The formula registry's Guard Recovery
"average recovery time" (`src/server/pilot/formulas/registry.ts:310`) is a different measure and is
left as it is.

**The coach screen that already shows one athlete's attempts.** `app/coach/attempt-log/page.tsx`
(gate `RoleSessionGate allowedRoles={['coach','admin']}`, `:500`; the client session maps both
`organization_admin` and `admin` to `admin`, `:100-106`). It loads the chosen athlete's attempts
through `GET /api/pilot/training-attempts?athlete_id=` (`:399-408`), which returns the newest 50
(`trainingAttempts.ts:276-289`, default limit 50) and drops an answer for any athlete other than
the one on screen (`:385-407`).

## 2. Every reader of training attempts (and of partial marks), and its gate

Search: every non-test file under `apps/web/{src,app,components,lib}` naming `training_attempts`,
`v_training_attempts_effective`, `training_attempt_partials`, `listAttempts`, `TrainingAttemptRow`,
`recordAttempt` or the route; then each route that imports those modules.

| Reader | Gate (OBSERVED) | What it reads | This lane |
|---|---|---|---|
| `GET /api/pilot/training-attempts` → `listAttempts` | `coach, organization_admin, admin, athlete` + `assertActorCanAccessAthlete` (`route.ts:23`, `:34-38`); athlete only themselves; no parent (`:16-21`) | whole rows incl. effective and partial fields | **reused, unchanged**: the new view reads only the rows this GET already returned to the coach page |
| `app/coach/attempt-log/page.tsx` | page gate coach/admin (`:500`) | the GET above | **+2 lines** (one import, one element) |
| `components/AthleteAttemptLog.tsx` (athlete's own log) | the GET above as the athlete | own rows | untouched; athletes see nothing new |
| `GET /api/pilot/training-attempts/review` | `coach` + access check (`review/route.ts:27`, `:32-39`) | review history | untouched |
| `falseProgress.ts:94-107` `getTransferReadout` ← `transfer-check` route, `progressionSuggestions.ts`, `athleteIntelligence.ts` | `coach, organization_admin, admin` + access check (`transfer-check/route.ts:22-31`) | counts `effective_made`, partials excluded | untouched; the new rule below is the same rule |
| `athleteIntelligence.ts:172` ← `athlete-intelligence` route and page | `coach, organization_admin, admin` + access check (`route.ts:34-43`); page coach/admin (`page.tsx:289`) | `listAttempts` rows passed through | untouched |
| `athleteDrillExposure.ts:226-243` ← `athlete-drill-exposure` route | staff + access check (`route.ts:21-31`) | `effective_achieved_value` for `rounds` | untouched |
| `blockReview.ts:311-318` ← `block-review` route | `coach, organization_admin, admin` (`route.ts:60`) | dates and context of attempts | untouched |
| `interventionEvidence.ts:120` ← `intervention-review` route | staff + access check (`route.ts:50-61`) | existence of an attempt id | untouched |
| `independentExecutions.ts:174`, `:296` ← `achievements/independent` | readers incl. athlete and parent + access check (`route.ts:40-58`) | attempt id link only | untouched |
| `behaviourObservations.ts:445`, `sessionAutoClose.ts:152-156` | server-internal | `attempted_at` | untouched |
| `components/CoachIndependentMarker.tsx:83` (recognition page) | the attempts GET | rows to pick from | untouched |
| `privacyTiers.ts:851` | registry | lists `training_attempt_partials` | untouched |

**No new reader.** No route, query, server function or role is added: the view is a pure function over
rows the coach page already holds, rendered on that page behind its existing gate.

## 3. The rule: missed, made, "the same thing", recovery

Each attempt row on the page is read once, with the fields the GET already returns:

- **Made:** `effective_made === true` and no partial mark (`partial_held` null).
- **Missed:** `effective_made === false` and no partial mark.
- **Where `effective_made` is empty:** if `effective_target_value` and `effective_achieved_value` are
  both present, made/missed is read from them by the row's `direction` (`at_least`: achieved ≥ target is
  made; `at_most`: achieved ≤ target is made, the same comparison as `computeMade`,
  `trainingAttempts.ts:173-181`). Otherwise the attempt is **neither**.
  INFERRED from the schema and view: on today's records this branch never fires (no target ⇒ no
  verdict by the check constraint; a dispute empties target, achieved and verdict together; a
  correction's verdict is computed with its target). It is there because the brief names it.
- **Neither:** a measurement (no target), a disputed attempt, a partly-done attempt (Q2 A on #2495).
  A neither attempt is never shown as a miss, never ends a recovery, but **is counted as an attempt**
  when counting attempts until the next make (it was an attempt; the entry says it was not made).
- **Why `effective_made` and not the raw `made`:** the effective verdict is the one every
  verdict-counting reader already uses (`falseProgress.ts:88-107`); reading raw `made` would show a
  coach-corrected make as a miss and a disputed attempt as a verdict, which changes what the records mean.
- **"The same thing":** same `metric_kind`, same `context_type`, same `context_id` (null equals null),
  same `direction` (today always equal for the same metric, section 1; kept so a future direction
  override is never mixed). Target: **see Q1** (recommended: a make counts as "made again" only at the
  same target or a harder one, read by direction).
- **Order:** `attempted_at`, then `attempt_id` to break an exact tie, so the order is stable.
- **For each missed attempt:**
  - *Next attempt at the same thing:* the first later attempt with the same key, any outcome, shown
    with its outcome word, numbers and time; or "No attempt at this since".
  - *Recovery:* the first later attempt with the same key that is **made** (and passes Q1's target
    rule): the number of attempts at the same key after the miss, up to and including that make, and the
    gym calendar days between the two attempts (`gymDayIso`, `src/lib/gymTime.ts:182`, the gym's zone);
    or "Not made again yet" with the number of attempts since.
- **Window:** the rows the page loaded (the athlete's newest 50 attempts, all metrics). Because the list
  is the newest 50, every attempt after a shown miss is also on the page, so each shown entry is exact;
  older misses are not shown, and the section says so in one line. No wider read is added (that would
  be a new reader).

## 4. What an entry holds, and its proposed words

Section heading **"After a miss"**, under the attempt list, for the athlete on screen only. One line
under it: *"Each missed attempt below, the next attempt at the same metric and place, and when it was
made again. From this athlete's newest 50 attempts. What happened, not why."*

One entry per missed attempt, newest miss first:

```text
Missed · Reps 8 (target 10) · Open floor · Dec 3, 4:10 PM
Next attempt: made · 10 (target 10) · Dec 3, 4:12 PM
Made again: 1 attempt later, same day
```

```text
Missed · Time 92s (target 90s) · Session · Dec 1, 5:00 PM
Next attempt: missed · 91s (target 90s) · Dec 2, 5:05 PM
Made again: 3 attempts later, 2 days later
```

```text
Missed · Hold 20s (target 30s) · Open floor · Dec 8, 6:00 PM
Next attempt: partly done · 25s (target 30s) · Dec 8, 6:05 PM
Not made again yet · 1 attempt since
```

Other words: next-attempt outcome `made` / `missed` / `measurement` / `partly done` / `disputed`;
"No attempt at this since"; empty state *"No missed attempts in this athlete's newest 50."* Numbers are
the effective (reviewed) values, as the counting reader uses. Units and labels reuse the page's
own metric and context words (`page.tsx:65-90`), copied into the new component, not shared.
No colour carries meaning; no `--locked`; no score, rate, average, grade, ranking or comparison with
another athlete; no "why", no suggestion, no flag, no message; nothing is written.

## 5. Who reads and writes

- **Reads:** exactly who opens the coach attempt log today: `coach`, and `organization_admin`/`admin`
  (both "admin" in the client session), each for an athlete the attempts GET lets them read
  (`assertActorCanAccessAthlete`, organization-scoped). The data is what that GET already returned on
  that page. Athletes and families: nothing new (the athlete's own log, `AthleteAttemptLog.tsx`, and
  every family surface are untouched).
- **Writes:** none. No table, no route, no POST, no audit row.
- **QUESTION FOR Jason:** none (no role question remains: the gate is the existing page's).

## 6. What will be built (one PR)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/src/lib/attemptRecovery.ts` (new) | pure `buildRecoveryEntries(rows)`: the section 3 rule; types for the fields it reads; no imports beyond `gymTime` | ~120 |
| `apps/web/components/CoachAttemptRecovery.tsx` (new) | `'use client'` section rendering section 4's words from `buildRecoveryEntries(attempts)`; design-system classes; no fetch | ~110 |
| `apps/web/app/coach/attempt-log/page.tsx` | +1 import, +1 element `<CoachAttemptRecovery attempts={attempts} />` after the attempt list, inside the existing `athleteId &&` block's list branch | +2 |
| `apps/web/src/lib/attemptRecovery.test.ts` (new) | the named test below | (test) |
| `apps/web/components/coachAttemptRecovery.test.tsx` (new) | renders the words; empty state; no fetch is made | (test) |
| `docs/current/RECOVER1_PLAN.md` | this plan (this PR); STATUS kept in step | (doc) |

Size outside tests: about 232 lines. One PR; no split.
Changed actions, named per the UI rule: one read-only section added to the coach attempt log; no
control added, moved or removed.

**Two lines on a shared page.** The brief says at most one line on a shared page; an element needs its
import, so this is two. If Overwatch wants one, the alternative is rendering the section from a new
coach page instead (a new page and a link, larger). Recommended: accept the two lines.

## 7. File allowlist

Exactly the files in section 6. Plus `apps/web/app/coach/attempt-log/page.test.tsx` **only if** an
existing assertion there breaks because the page now renders the section (named in the PR if so; no
assertion weakened). Anything else is a stop. Not touched: `trainingAttempts.ts`, the attempts and
review routes, `falseProgress.ts`, `AthleteAttemptLog.tsx`, the effective view, the partials table,
`formulas/registry.ts` (Guard Recovery stays unsupported), every registration file, open lanes' files.

## 8. Routes, roles, gates, migration

- **New route:** none. **Role or gate change:** none (`requireRole`, `RoleSessionGate`,
  `allowedRoles`, permission lines unchanged). **Migration:** none. **New table:** none.
- **No warning, gate or block added.** Nothing changes a plan, flags an athlete or sends a message. No AI.

## 9. The named pass/fail test

**`apps/web/src/lib/attemptRecovery.test.ts`** (`npx jest src/lib/attemptRecovery.test.ts`, run from
`apps/web`; jest, runs here and in CI's `validate`). Passes only if all hold:
1. a miss then a make at the same key: next attempt = the make; 1 attempt; same day (0 days);
2. a miss, a miss, then a make two gym days later: the first miss shows next attempt = the second miss and "made again 2 attempts later, 2 days later"; the second miss gets its own entry (1 attempt later);
3. `time_seconds` (`at_most`): 92 at target 90 is a miss, 89 is a make; `reps` (`at_least`) the reverse; the comparison agrees with `computeMade` for every metric in `DEFAULT_DIRECTION`;
4. a coach-corrected attempt (`made` false, `effective_made` true) is a make; a disputed one (`effective_made` null, effective numbers null) is neither; a partly-done one (`partial_held` set, `effective_made` false) is neither, is counted as an attempt, and never ends a recovery; a measurement is neither;
5. different `context_type`, different `context_id`, or different metric is not "the same thing";
6. a make at an easier target does not end a recovery, at the same or harder target it does (Q1 A; changes with the ruling);
7. no later make: "not made again yet" with the attempts since; no later attempt: none;
8. gym days: 23:30 and 00:30 the next gym day (America/New_York) count as 1 day, not 0;
9. input order does not matter (rows arrive newest first); equal times are ordered by attempt id.

Watched red: before READY, the comparison is flipped and the partial exclusion removed in a scratch
copy (`npm run mutation:prove`), and the test must fail on each; the result goes in the PR.

Reviewers: two fresh-context subagents, given the brief and the diff: one on who can read what across
organizations and roles, and that the view reads only this athlete's own records; one on whether every
reader in section 2 still means what it meant and the missed/made rule matches each metric's direction.

## 10. Questions (recommended option first)

**QUESTION FOR App Overwatch: Q1. Does a make at an easier target count as "made again"?**
- **A (recommended): no; only a make at the same target or a harder one** (higher for `at_least`,
  lower for `at_most`). An easier make still counts as an attempt in between. A make at an easier target
  is not making the same thing again, and showing it as recovery would say more than happened.
- B: any target; the entry shows the make's target so the coach sees it was easier.
- C: only the exact same target (a harder make does not end it).

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "recovery time", "time to
recover", "next attempt", "missed attempt", "CAP-G-018", "CAP-G-019", "recover", "regress"),
`docs/research/` (searched "recovery time", "recover"), `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md`
(`:66-67`, `:244-245`), `PRODUCT_CAPABILITIES.json` (CAP-G-018 `:4916`, CAP-G-019 `:4944`: domain
intent and failure_learning only, no rule), `docs/current/CLOUD_LANE_RULES.md`, this lane's brief, the
OVERWATCH comments on #2495 (partials: Q2 A, used above, not re-asked).
`docs/content-review/w4-sizing/W4_SIZING.md` has no RECOVER item (this lane comes from CONFIRM-XW).

## 11. Out of scope (named, not built)

- A stored link from a miss to the next attempt, or a coach choosing it (a new table and route).
- Recovery across more than the newest 50 attempts (a new or wider read).
- Any average, rate, trend or "time to recover" number across misses; anything for athletes or families.
- Guard Recovery in the formula registry.

## 12. Session check

This session schedules its own check about every 30 minutes while the PR is open (a one-shot scheduled
message back into this session, renewed at each check).
