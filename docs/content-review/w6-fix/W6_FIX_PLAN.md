# W6-FIX: plan for the Codex findings on the W6-TRK coach plan screens (plan only)

Lane W6-FIX. Work item: Codex's after-the-fact review of the merged W6-TRK PRs
(Jason's OW37-02 "A", `docs/current/OWNER_DECISIONS.md` line 746). Each finding
below was re-read on the PR and checked against `main` at
`93afb2f9` (2026-11-30). Labels: OBSERVED (read in code, file:line on that
main), INFERRED.

Rulings that bind and are not reversed: OD-2026-11-28-012 (every listed plan can
be started; sequential, not date-tied; facts-only coach view), OD-2026-11-29-001
(training holds warn and never block), OD-2026-11-28-001 (review bypass), the
minors and coach/athlete access rules as built. No new feature, no screen
redesign, no migration, no permission or gate change.

## Findings, checked against main

| # | Codex finding | On main now | Plan |
|---|---|---|---|
| 1 | #2277 `PlanProgress.tsx:119` P1: a late progress reply for athlete A shows under B | PARTLY FIXED by #2280: `load()` drops a reply that is not the latest read (`PlanProgress.tsx:140-158`). STILL OPEN (OBSERVED): `act()` reloads with the `athleteId` it closed over (`PlanProgress.tsx:181`), and the picker is not disabled while a write runs, so: press Mark for A, switch to B, A's write returns, `load(A)` becomes the latest read and A's plan shows under "B" with A's block ids behind the buttons | FIX: hold the chosen athlete in a ref; after a write, reload the athlete chosen NOW; `load()` drops any answer whose athlete is no longer chosen. Test: the switch-during-write sequence |
| 2 | #2277 `PlanProgress.tsx:170` P1: the issue route's `hold_warning` is not shown | OPEN (OBSERVED): `send()` keeps only `error` and `issue_id` (`PlanProgress.tsx:45`); the issue route returns `hold_warning` on 201 and on the 200 already-issued answer (`app/api/pilot/workout-templates/issue/route.ts:134,161`) | FIX: read `hold_warning` the way `app/coach/workout-templates/page.tsx:127-145` does (scope label, or "could not be read" for anything present but unreadable) and show the same two sentences (`page.tsx:604-614`). Warn only, nothing blocked (OD-2026-11-29-001). The page's helper cannot be imported (a Next page module), so a copy of the 15-line reader sits in PlanProgress with a pointer to the original |
| 3 | #2277 `PlanProgress.tsx:167` P2: the request key is dropped on an unsettled answer | OPEN (OBSERVED): `delete issueKeys.current[...]` runs on every answer (`PlanProgress.tsx:213`), and `chooseAthlete` wipes all keys (`:167`) | FIX: keep the key until a settled answer, exactly the existing client's rule (`workout-templates/page.tsx:383-387`: 201, 200 `already_issued`, 409 `WORKOUT_ISSUE_REQUEST_KEY_REUSED`); key by athlete and session so switching athletes neither drops nor reuses another athlete's key. A thrown fetch also keeps the key |
| 4 | #2277 `PlanProgress.tsx:200` P2: issued references kept after switching athlete | FIXED by #2280 for the switch itself (`chooseAthlete` clears `issued`, `PlanProgress.tsx:166`). STILL OPEN (OBSERVED): an issue for A that answers after the switch writes A's `issue_id` into the cleared map (`:214-216`), so B's row says "Issued from here" and Mark done sends A's issue id | FIX: record the issue only when its athlete is still the one chosen. Test: switch while an issue is in flight |
| 5 | #2276 `athletePlanAdvance.ts:132` P1: adjacent advances not serialized | OPEN (OBSERVED): `completeBlockAndOpenNext` reads the plan outside any transaction and calls `setDevelopmentBlockStatus` twice, each its own autocommit (`athletePlanAdvance.ts:121-132`); a stale read can set a completed next block back to active | FIX, keeping the status path Overwatch named (O-ADVANCE A on #2268: "through `setDevelopmentBlockStatus`"): hold a transaction-scoped advisory lock on (organization, athlete, "plan-advance") for the whole click, read the plan again AFTER taking it, then make the same two `setDevelopmentBlockStatus` calls. A second advance for the same athlete waits for the first to finish and then sees the next block already completed, so it never reopens it. Membership floor and reach are checked as before (`assertMayWrite`, `loadPlan`). Test (pg): two advances on adjacent blocks run at once; the later must not set a completed block back to active |
| 6 | #2276 `athletePlanAdvance.ts:185` P1: overlapping re-dates shift twice | FIXED on main by #2280: row lock and re-read (`athletePlanAdvance.ts:165-178`), pg test `athletePlanAdvance.pg.test.ts:510`. Reply only |
| 7 | #2279 `PlanProgress.tsx:239` P2: "Athletes on this plan" not refreshed after a mark | OPEN (OBSERVED): that list is read only on `[open, trackId]` (`PlanProgress.tsx:118-137`) | FIX: read it again after a successful Mark, Skip or Undo. Test |
| 8 | #2280 `PlanProgress.tsx:296` P2 and #2275 `athletePlanProgress.ts:145` P2: start labels and start order | OPEN (OBSERVED): `start_number` is cast to text and `order by ... start_number` sorts that text (`athletePlanProgress.ts:143,152`), so start 10 sorts before 2; starts on two versions of a plan are ordered by `t.name, b.track_id`, not by when they were made; the screen numbers the array (`PlanProgress.tsx:296`) | FIX (server): order by the numeric start number, then put the plans in the order they were started (the earliest `created_at` of each start's blocks). No key is added to the answer (the facts-only key pin stays). The screen keeps "Start N" by position, which is then chronological. Test (pg): ten-plus starts, and starts on two versions |
| 9 | #2272 `StartOnPlan.tsx:82` P2: a failed roster load cannot be retried | OPEN (OBSERVED): `rosterState` goes to `unavailable` and the effect reads only from `idle` (`StartOnPlan.tsx:65,82`). The same pattern is in `PlanProgress.tsx:101,112` (not a Codex finding; see Q2) | FIX: a "Try again" button under the failure line that sets the state back to `idle`, as `workout-templates/page.tsx` does for its roster. Test |
| 10 | #2271 `athleteTrackStart.ts:224` P2: start idempotency uses mutable `starts_on` | OPEN (OBSERVED): the match is per block on current `starts_on` (`athleteTrackStart.ts:220-226`); a re-dated or edited block no longer matches, so a repeat of the original start writes the moved blocks again and returns the unmoved ones (a partial second start) | A full fix needs a stored start id or original start date: a migration, out of this lane (brief: "stop and ask"). See Q1 for the no-migration option |
| 11 | #2271 `athleteTrackStart.ts:169` P2: membership and athlete soft-delete not re-checked in the write transaction | OPEN (OBSERVED): the in-transaction athlete read has no `deleted_at is null` (`athleteTrackStart.ts:172-176`) and the membership is checked only before the transaction (`:154`) | FIX: inside the transaction, read the athlete `where deleted_at is null ... for share` and the actor's active write-role membership `for share` (the same predicate as `hasBlockWriteMembership`, `athleteDevelopmentBlocks.ts:205-210`); either missing refuses as today (null / the same Forbidden message). The share locks make a concurrent deactivation or soft-delete wait for this commit. A coach's reach is "a live athlete of this gym" (`access.ts:37-39`), so the athlete lock covers it. Test (pg) |
| 12 | #2270 apply script P1: unbounded ALTER lock wait | FIXED on main by #2280: `set local lock_timeout = '10s'` before the SQL (`scripts/pilot-apply-athlete-development-block-source-track-migration.mjs:109`). Reply only |
| 13 | #2273 apply script P2: readiness check misses columns | OPEN (OBSERVED): counts 8 columns, omits `created_at`, checks nullability only on `state` (`scripts/pilot-apply-athlete-track-session-progress-migration.mjs:66-81`) | FIX (a few lines): all nine columns, with `is_nullable = 'NO'` on the eight NOT NULL ones (`issue_id` is nullable). The migration is already applied in production; this only changes what a re-run asserts |
| 14 | #2274 | No Codex comments on #2274 when read (2026-11-30). Re-read at each check |

## PR split

One build PR, `claude/peaceful-sagan-xg5q4e` (this branch carries the plan
commit; the build commits follow it after the GO). Estimated changed lines
outside tests: PlanProgress.tsx ~110, StartOnPlan.tsx ~15,
athletePlanAdvance.ts ~60, athletePlanProgress.ts ~25, athleteTrackStart.ts ~25
(~45 with Q1 A), apply script ~6. About 240-260, under 400, so one PR.

Allowlist: `apps/web/app/coach/class-plans/{PlanProgress,StartOnPlan}.tsx` and
their tests; `apps/web/src/server/pilot/{athletePlanAdvance,athletePlanProgress,athleteTrackStart}.ts`
and their unit and pg tests;
`apps/web/scripts/pilot-apply-athlete-track-session-progress-migration.mjs`;
this plan file. No route file changes are expected. No migration. No
permission, role or gate line changes.

Collision check (2026-11-30, open PRs #2288, #2287, #2286, #2150): none touches
any allowlisted file.

## Tests that must fail before the fix

Screen (jest, runs here): items 1, 2, 3, 4, 7, 9. Server (pg suites, cannot run
in this container, no Postgres; CI's `pg` job runs them: `scripts/ci-classify-paths.mjs` returns `migrations=true` for athletePlanAdvance.ts and its pg test, checked 2026-11-30): items 5, 8, 11, and
10 if Q1 A. Each new test is run against the unfixed code first where it can be
run here; for pg tests the before-fix failure is shown by a CI run of the test
commit alone, pushed before the fix commit.

## Reviews

Builder plus two adversarial reviewers (fresh-context subagents given the brief
and the diff): wrong-athlete writes and concurrency are data integrity.
