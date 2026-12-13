# ATTEMPTLINK-1 plan (read-only; nothing built)

Lane ATTEMPTLINK-1, wave 3. Checked at origin/main 721ae84.

## Findings, each confirmed at origin/main

- **R2 B-F9 CONFIRMED.** `apps/web/src/server/pilot/trainingAttempts.ts:264` makes `attemptId = randomUUID()` on every call; the insert (:266-270) has no conflict handling. `apps/web/app/api/pilot/training-attempts/route.ts:138-153` passes no id. Both screens (`app/coach/attempt-log/page.tsx:612-626`, `components/AthleteAttemptLog.tsx:283-290`) send no id, so a retry after a lost answer inserts a second row. The table's key is `(organization_id, attempt_id)` (`infra/azure/pilot_slice_postgres_training_attempts_migration.sql:44`), `attempt_id` is `text`, so a client-made UUID fits with no migration.
- **R2 B-F8 CONFIRMED (coach page).** `attempt-log/page.tsx:630-638` clears target, achieved, note and partly-done parts after a save, from the latest state, not what was sent (`handleRecord` reads `form` at :585-600 and clears at :633-638 after the await). Text typed while the save runs is wiped. The athlete log has the same shape (`AthleteAttemptLog.tsx:292-295`); the brief names only the coach page for B-F8, so the athlete log's clearing is left alone unless Overwatch says to include it (QUESTION below, one line).
- **18E-F4 (coach half) CONFIRMED.** The coach form offers "Session" (`attempt-log/page.tsx:103`) but sends no `context_id` for it (`contextId` is set only for `drill_assignment`, :602-609). The server already accepts and checks a session id for this athlete and organization (`trainingAttempts.ts:84-86`, :254-260). The athlete log keeps "open floor" (`AthleteAttemptLog.tsx:276`), not touched (Overwatch ruling 2026-12-11, 27C-F1 / 26E-F1).
- Not already fixed: no `request_key`/id support in `trainingAttempts.ts` or its route; `git log` on these files shows only #2663 since.
- OWNER_DECISIONS search: not run against the full file (20,698 lines) beyond grepping "27C-F1|26E-F1|open_floor|open floor"; no hit in that file. The ruling is in the brief. UNVERIFIED that no other entry covers attempts + retry.

## Fix per finding

1. **B-F9.** Screen (both): a UUID (`crypto.randomUUID()`) made once per press of save, held in a ref, sent as `attempt_id`; reused for a retry of the same press; dropped after a confirmed save or when the values change. Route: reads optional `attempt_id`; must be a UUID string, else 400 with the same style of refusal. `recordAttempt` takes optional `attemptId`. When given: insert with `on conflict (organization_id, attempt_id) do nothing returning`. If no row inserted, read the stored row by `(organization_id, attempt_id)`; return it only when athlete, recorder (`recorded_by_account_id`), context type and id, metric, target, achieved, note and partial marks are all equal; otherwise refuse with a generic "That attempt id was already used for a different attempt." The read is by the caller's own organization, and the refusal text names nothing from the row, so another athlete's or another gym's row is never revealed. The stored attempt for another organization cannot match because the conflict key includes the organization id. Athlete/role/medical checks run first, exactly as today; a replay of an identical attempt is checked the same way and returns the stored row (the medical restriction note is recomputed, as today). A partial-mark insert stays one transaction with the same conflict rule on the attempt row; the mark is inserted only when the attempt row was.
2. **B-F8.** Capture what was sent at press time; after a successful save clear each field only if it still equals the sent value; if the coach changed it, keep it.
3. **18E-F4 (coach).** When context is "Session", read the athlete's sessions from `GET /api/pilot/sessions/list?athlete_id=` (coach and admin may already read it; same pattern as the assignments read: kept with the athlete, a failed read is said with a retry), and show a "Which session" picker (date, newest first). Required, like the assignment picker; sent as `context_id`. Server check already exists. Labels on listed attempts say the session's date. No change to roles.

## File allowlist (apps/web)

- `src/server/pilot/trainingAttempts.ts`
- `app/api/pilot/training-attempts/route.ts`
- `app/coach/attempt-log/page.tsx`
- `components/AthleteAttemptLog.tsx` (attempt id only)
- tests: `src/server/pilot/trainingAttempts.test.ts`, `trainingAttempts.pg.test.ts` (already exists; the real-database case cannot run in this container, left for `pre-release-migrations.yml`), `app/api/pilot/training-attempts/route.test.ts`, `app/coach/attempt-log/page.test.tsx`, plus a small test for the athlete log if one exists.
- `apiRouteInventory.json` unchanged (no new route).

## Named test and negative control

`app/api/pilot/training-attempts/route.test.ts` plus `trainingAttempts.test.ts`: same id and same values twice returns one stored attempt; same id with a different value, athlete or author refuses; an id from another organization neither returns nor changes the row. Negative control: run the same cases against origin/main's source, which must fail. Page tests for B-F8 and the session picker likewise fail on main.

## Size

About 250-320 changed lines outside tests. One PR.

## Questions

None blocking. For Overwatch (one line, recommended first): also stop the athlete log wiping typed text on save (same fix, tiny), or leave it? Recommended: leave it, since the brief lists only the coach page. Checked, not answered in: the brief, CLOUD_LANE_RULES, ATTEMPTS1_PLAN_A.

MIGRATIONS: NONE
