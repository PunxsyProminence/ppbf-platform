STATUS: WAITING-FOR-OVERWATCH

# TRAIN-3 PR a plan: a retried completion counts once; every verify and dispute leaves an audit row

Read-only plan. Nothing is built. All lines checked at origin/main fb5bbcd (TRAIN-2 PR b d762e81e is in it). Labels: OBSERVED = read in code.

## Findings at origin/main
- 22C-F11 CONFIRMED (OBSERVED). `recordCompletion` makes its own id on every call (`apps/web/src/server/pilot/progression.ts` ~569-576) and inserts it (~606-621); the athlete page POSTs with no id (`apps/web/app/athlete/progression-intelligence/page.tsx` 554-559). A retry after a lost reply stores a second row and `touchAssignmentProgress` counts it (~540-545).
- TRAIN-AUDIT-1 CONFIRMED (OBSERVED). `verifyCompletion` (progression.ts ~739-757) is one `update ... set verification_status, verified_by_account_id, verified_at`; no `writePilotAuditEvent` call, and a dispute overwrites the earlier verifier.
- 22C-F8 CONFIRMED (OBSERVED) for PR b: the only write to `pilot.progression_gaps.status` is `'assigned'` (progression.ts 520). Not in this PR.

## Fix per finding
1. 22C-F11: the athlete page makes one UUID per intended save (kept in a ref until the save succeeds or the athlete changes the entry) and sends it as `completion_key`. The route validates it as a UUID (400 otherwise; absent = today's behaviour for coach, guardian and card callers). `recordCompletion` takes the key and uses `completion_<key>` as `completion_id` (already the primary key, no schema change), `insert ... on conflict (completion_id) do nothing`. On a repeat it reads the stored row and treats it as the same save only when organization, assignment, athlete, reps and notes match; anything else is a 409. A repeat returns the stored row, writes no second row and calls `touchAssignmentProgress` once (it is a recount, harmless). Pattern: LOSTREPLY-1 PR a #2592 (`createCoachObservationOnce`).
2. TRAIN-AUDIT-1: `verifyCompletion` reads the row `for update` in its transaction, and in the same transaction writes one `pilot.audit_events` row per verify and per dispute through `writePilotAuditEvent(..., client)`: event_type `update` (already legal, so no migration), entity_type `assignment_completion`, entity_id the completion, details = from status, to status, previous verifier account, previous verified_at, assignment id, athlete id. The earlier verifier therefore stays on record in the audit row; the live column keeps showing the latest. A verify or dispute that changes nothing (same status, same verifier) still writes a row. The same-write verify at the end of the completions POST goes through the same function, so it is covered.

## Rules that do not change
Who may verify, dispute, complete or tick is unchanged (no `requireRole`, access check or guardian rule edited). OD-2026-10-05-024 item 5 (a disputed completion does not count) and "Verify is not final" are untouched: `touchAssignmentProgress` is not edited. No new warning, no AI, no migration.

## File allowlist
- `apps/web/src/server/pilot/progression.ts` (recordCompletion, verifyCompletion)
- `apps/web/app/api/pilot/progression/completions/route.ts` (read and validate the key; pass it through)
- `apps/web/app/athlete/progression-intelligence/page.tsx` (the save's id only)
- tests: `route.test.ts` beside the route, a new `progressionCompletionOnce.pg.test.ts`, `progressionDispute.pg.test.ts` (audit rows)
The coach page and the card page are not touched in PR a. Overlap with open PRs (#2596, #2597, #2598): none; the other open TRAIN-3 file set is this lane's own.

## Named test (pass/fail)
`progressionCompletionOnce.pg.test.ts` (pg suite) plus the route unit test: (a) the same key twice stores one row and the assignment counts one; (b) the same key with different reps is a 409; (c) a key from another organization is a 409 and stores nothing; (d) verify then dispute writes two audit rows, the second showing the first verifier; (e) no key behaves as before. Negative control: the same cases run against origin/main's progression.ts and fail (two rows, no audit rows). If the pg suite cannot run in this container, the route unit test with a mocked store runs and the pg file runs in CI; I will say which.

## Size
About 150 changed lines outside tests (progression.ts ~90, route ~20, page ~25); tests extra.

## PR b (22C-F8), plan only, own PR and own GO later
The schema already allows `identified, assigned, in_progress, completed, deferred` (progression migration line 48; the gap-recovery migration only widens gap_type). Readers already treat `completed` and `deferred` as closed (`passbook.ts` 857). Proposed control: a staff-only `PATCH /api/pilot/progression/gaps` setting `deferred` or `completed` (and back to `identified` to reopen), with an audit row, and a button per gap on the coach progression-intelligence page. No new state or column is needed, so no QUESTION is expected.

MIGRATIONS: NONE
