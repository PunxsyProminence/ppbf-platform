STATUS: BUILDING

# FAIL-1 plan: partial outcomes on training attempts (CAP-G-002)

```text
SESSION: FAIL-1 (claude/gallant-feynman-v2c3dd)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (checked against the files of open PRs #2494, #2479, #2408, #2364 on 2026-12-07)
SCOPE: CAP-G-002 "Partial outcomes", lane FAIL-1 started by App Overwatch on 2026-12-07 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing")
```

Plan only. Nothing is built until a comment starting `OVERWATCH: GO`.
Labels: OBSERVED (read in a file at `main` `925ee136`, file:line given), INFERRED, UNVERIFIED.

## 1. What exists already (OBSERVED)

**Storage.** `pilot.training_attempts` holds one row per attempt with `made boolean null`
(`infra/azure/pilot_slice_postgres_training_attempts_migration.sql:39`). `made` is computed by the
server from target, achieved and direction (`apps/web/src/server/pilot/trainingAttempts.ts:157-164`,
`:195`) and the table forces "a verdict iff a target" (`..._training_attempts_migration.sql:50-51`).
There is no partial value anywhere on an attempt.

**The attempts migrations add side tables, never alter the attempt.** Coach reviews live in
`pilot.training_attempt_reviews`, which "adds no update or delete path back into
pilot.training_attempts" (`infra/azure/pilot_slice_postgres_training_attempt_reviews_migration.sql:1-13`),
and `pilot.v_training_attempts_effective` reconciles them. A disputed attempt abstains: its effective
verdict is NULL so "verdict-bearing analytics ... must count a disputed attempt as neither a make nor a
miss" (same file `:41-45`, `:168-182`; owner-ratified 2026-09-08 per its table comment).

**Route.** `app/api/pilot/training-attempts/route.ts`: GET and POST for
`coach, organization_admin, admin, athlete` (`:23`), each gated by `assertActorCanAccessAthlete`
(`:32`, `:61`; an athlete passes only for themselves; parents have no read or write, `:16-21`).
The review route is coach-only (`app/api/pilot/training-attempts/review/route.ts:27`).

**Screens.** Coach: `app/coach/attempt-log/page.tsx` (page gate `['coach','admin']`, `:452`; record
form `:400-449` and `:477-528`; badge made/missed/measured `:201-207`; review controls coach-only, `:332`).
Athlete: `components/AthleteAttemptLog.tsx` (own open-floor attempts; label `:74-77`, `:336`),
rendered inside `components/AthleteWorkspace.tsx`.

**Achieved against target.** Already stored and shown (`target_value`, `achieved_value`), unchanged by this lane.

## 2. Every reader of `made` (and of attempts), and what this lane does to it

Search: every non-test file under `apps/web/{src,app,components,lib}` that names
`training_attempts`, `v_training_attempts_effective`, `TrainingAttemptRow`, `listAttempts` or the
route, then `made`/`_made` inside them; plus open PR #2494's `independentExecutions.ts`.

| Reader | What it reads | Counts makes? | After this lane |
|---|---|---|---|
| `src/server/pilot/falseProgress.ts:94-104` `getTransferReadout` | `effective_made` makes/misses per context class | **yes, the only counter** | A partial attempt counts as neither a make nor a miss (dropped from both sides), the dispute rule. Attempts with no partial mark: unchanged query result. See Q2 |
| ← `progressionSuggestions.ts:516`, `app/api/pilot/coach/transfer-check/route.ts:33`, `athleteIntelligence.ts:173` | the readout above | via it | follow it; no code change |
| `trainingAttempts.ts:127-141` `FIELDS`/`FROM` (listAttempts, recordAttempt) | the view's `made`, `effective_made`, `corrected_made` | no | adds two nullable fields `partial_held`, `partial_did_not_hold`; every existing field unchanged |
| `app/coach/attempt-log/page.tsx:90-93`, `:201-207`, `:228`, `:305` | `made`, `corrected_made` for labels | no | shows "partly done" in place of made/missed/measured when a partial mark exists (FAIL-1b) |
| `components/AthleteAttemptLog.tsx:74-77`, `:106`, `:336` | same, athlete's own | no | same, FAIL-1b |
| `athleteIntelligence.ts:129-131`, `:172` and `app/coach/athlete-intelligence/page.tsx:396-399` | passes rows through; page shows a count of rows | no | two new nullable fields ride through; count unchanged |
| `athleteDrillExposure.ts:226-243` | `effective_achieved_value` for `rounds` | no | unchanged (achieved value is not touched) |
| `blockReview.ts:311-318`, `sessionAutoClose.ts:152-156`, `behaviourObservations.ts:445`, `interventionEvidence.ts:120` | existence / dates of attempts | no | unchanged |
| `#2494 independentExecutions.ts:148`, `:251` (SKILL-1, open) | `attempt_id` link only | no | unchanged; no SKILL-1 file is edited |

## 3. What "partial" is recorded as, and its source

- **Source: the coach, by hand, when recording the attempt.** Nothing computes it, no AI, no score.
- **Stored as:** a new side table `pilot.training_attempt_partials`, one row per attempt at most:
  `organization_id`, `attempt_id` (composite FK to the attempt, cascade on delete, so erasure keeps
  working), `held` text and `did_not_hold` text (both required, not blank, at most 500 characters),
  `marked_by_account_id`, `marked_at`. Primary key `(organization_id, attempt_id)`. In-place UPDATE
  refused by a freeze trigger (the reviews table's mechanism). Written in the same transaction as the
  attempt, so an attempt is never saved half-marked.
- **The attempt row is never touched.** `made` is still computed exactly as today from target and
  achieved and is never rewritten or nulled. The partial mark sits beside it, as a review does.
- **"Unknown why" stays valid:** the two fields say which part held and which did not, never why.
  No reason field is required.
- **Reads:** `listAttempts`/`recordAttempt` left-join the partial row and return `partial_held` and
  `partial_did_not_hold` (null when unmarked). `marked_by_account_id` is not returned (the same rule
  the DTO already keeps for the reviewer id, `trainingAttempts.ts:102-105`).

## 4. What will be built (two PRs)

### FAIL-1a: storage, server, route (one build PR)

| File | Change | Lines (est.) |
|---|---|---|
| `infra/azure/pilot_slice_postgres_training_attempt_partials_migration.sql` | new table, freeze trigger, index-free (PK covers reads), comment; idempotent | ~70 |
| `apps/web/scripts/pilot-apply-training-attempt-partials-migration.mjs` | runner on the reviews runner's pattern; `set local search_path to pg_catalog` before its readiness read (as `pilot-apply-goal-links-migration.mjs:134`) | ~145 |
| `apps/web/package.json` | `pilot:apply-training-attempt-partials`, `test:migrations:training-attempt-partials` (registration file) | +2 |
| `.github/workflows/apply-migrations.yml` | the slug in its three lists (registration file) | +3 |
| `apps/web/src/server/pilot/trainingAttempts.ts` | `recordAttempt` takes optional `partial: {held, didNotHold}`; when given, attempt + mark insert in one `withTransaction`; when not, the existing path unchanged. `FIELDS`/`FROM` add the left join and two fields | ~+55 |
| `apps/web/app/api/pilot/training-attempts/route.ts` | POST accepts optional `partial: {held, did_not_hold}`; validated; refused 403 unless the caller's role is `coach`, `organization_admin` or `admin` (Q1 B; never the athlete). GET unchanged except the two fields in its rows | ~+25 |
| `apps/web/src/server/pilot/falseProgress.ts` | `and not exists (partial mark)` in the readout's where clause, comment citing the dispute rule (Q2) | ~+6 |
| `apps/web/src/server/pilot/privacyTiers.ts` | add `pilot.training_attempt_partials` to the staff-only sensitivity list beside `pilot.behaviour_observations` | +2 |
| tests: new `trainingAttemptPartials.pg.test.ts`; `migrationDispatchCoverage.test.ts`; `privacyTiers.test.ts`; `app/api/pilot/training-attempts/route.test.ts` | | (tests) |

Size outside tests: about 310 lines.

### FAIL-1b: the screens (second PR, after FAIL-1a merges)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/app/coach/attempt-log/page.tsx` | a "Partly done" choice on the record form, shown to the coach role only, opening two fields "What held" / "What did not hold"; the card shows a "partly done" badge (icon plus word, not colour alone, never `--locked`) in place of made/missed/measured, then "Held: … · Did not hold: …"; numbers unchanged | ~+60 |
| `apps/web/components/AthleteAttemptLog.tsx` | the athlete's own list shows "Partly done" and the two lines (Q3). The athlete's own record form gets no partial choice | ~+20 |
| tests: `app/coach/attempt-log/page.test.tsx`, `components/athleteAttemptLog.test.tsx` | | (tests) |

Size outside tests: about 80 lines. Changed actions, named per the UI rule: one control added on the
coach's record form; nothing moved or removed.

## 5. File allowlist

FAIL-1a: exactly the files in its table above. FAIL-1b: exactly the files in its table.
Anything else is a stop. Not touched: SKILL-1's `independentExecutions.ts` and its tests (#2494),
PHYS-1's mobility files, PMD-1's files, `docs/current/ACTIVE_WORK.md`, the review route, the
effective view (it is not redefined: re-running the reviews migration would otherwise undo a change
to it, INFERRED from its `create or replace view` at `:141`).

## 6. Routes, roles, gates, migration

- **New route:** none. The existing POST/GET `/api/pilot/training-attempts` carry the new field.
- **Roles:** reading is unchanged: the same callers who read an attempt today read its partial mark
  (staff, and an athlete for their own attempts; no parent). Writing a partial mark: `coach`, `organization_admin`, `admin`;
  never the athlete (Q1 B, OVERWATCH on #2495). No change to `requireRole` sets, `allowedRoles`, `RoleSessionGate` or any page gate.
- **No warning, gate or block added.** An attempt without a partial mark saves exactly as today.
- **Migration:** none in this plan PR. The build names one, `training-attempt-partials` (FAIL-1a). Overwatch applies it; this lane never does.
  It must be applied before FAIL-1a's code deploys, because the attempt read joins the new table
  (INFERRED from the change itself).

## 7. The named pass/fail test

**FAIL-1a: `apps/web/src/server/pilot/trainingAttemptPartials.pg.test.ts`**
(`npm run test:migrations:training-attempt-partials`). Passes only if all hold, on a real Postgres:
1. a coach records a partly-done attempt: one attempt row and one mark; the attempt's `made` equals
   what `computeMade` gives from its numbers (the mark never alters it);
2. an attempt recorded without a mark reads byte-identical to the same select without the join;
3. the transfer readout: counts for unmarked attempts unchanged; a marked attempt is in neither side;
4. UPDATE on a mark is refused; deleting the athlete cascades the attempt and the mark;
5. through the real route: `coach`, `organization_admin` and `admin` may mark (Q1 B); `athlete` sending a mark gets 403 and no
   row is written; a coach of another organization gets the hidden not-found; an athlete reading
   their own attempts sees the two fields and no account id;
6. the migration runs twice cleanly.

Where it runs: here and in CI's `pg` job. CAN run here: on 2026-12-07 at `925ee136`, after `npm ci`,
`npm run test:migrations:training-attempt-reviews` passed 22 of 22 in this cloud container (embedded
Postgres started). AGENT_KERNEL's "Running the tests" line says a container cannot; that line is out
of date for this container, reported here, not edited (outside this lane's files).

**FAIL-1b:** `apps/web/app/coach/attempt-log/page.test.tsx` (jest, runs here).

Reviewers per PR: two fresh-context subagents, one on who can read and write what across
organizations and roles, one on whether every reader in section 2 still means what it meant.

## 8. Questions (recommended option first)

**Rulings (OVERWATCH: GO comment on #2495): Q1 B, Q2 A, Q3 A.** The questions as asked are kept below.

**QUESTION FOR App Overwatch: Q1. Who may mark an attempt "partly done"?**
- **A (recommended): the coach role only.** The brief says "the coach decides", and the attempts
  code already makes a coaching judgement about an attempt coach-only (the review route, `REVIEW_ROLES = ['coach']`).
- B: every staff role that may record an attempt (coach, organization_admin, admin). The athlete never.

**QUESTION FOR App Overwatch: Q2. How does a partly-done attempt count in the transfer readout (the one reader that counts makes)?**
- **A (recommended): as neither a make nor a miss.** It drops out of both sides, the rule already
  used for a disputed attempt (reviews migration `:41-45`). Counting it by its numbers would count a
  half-done attempt as a clean make or miss, which is the change of meaning the brief rules out.
- B: as a miss (the ledger is failure-first; part of it failed).
- C: by its numbers, as today (no change to `falseProgress.ts`).

**QUESTION FOR App Overwatch: Q3. Does the athlete see "what held / what did not hold" on their own attempt log?**
- **A (recommended): yes.** They already read their own notes and the coach's review reason through
  the same rows (`trainingAttempts.ts:78-112`); no new reader is added.
- B: they see "Partly done" only, without the two lines.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "partial", "partly",
"attempt", "made", "failure-first", "perception failure"), `docs/research/`,
`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md` (CAP-G-002 row `:57`),
`PRODUCT_CAPABILITIES.json` (domain G `:396-408`, CAP-G-002), `docs/current/CLOUD_LANE_RULES.md`,
this lane's brief. `docs/content-review/w4-sizing/W4_SIZING.md` has no CAP-G-002 item (this lane
comes from CONFIRM-XW, not W4 sizing).

## 9. Out of scope (named, not built)

- Marking a partial outcome on an attempt after it was recorded, or on an athlete-recorded attempt
  (would need a new route; a later lane if wanted).
- Perception failure vs decision failure, differentiated failure response, linking a failed attempt
  to the next one: other domain-G requirements, not CAP-G-002.
- Any score, rate, or computed "partial" verdict.

## 10. Session check

This session schedules its own check about every 30 minutes while the PR is open (a one-shot
scheduled message back into this session, renewed at each check). ACK PROCEDURE 2026-11-24.
