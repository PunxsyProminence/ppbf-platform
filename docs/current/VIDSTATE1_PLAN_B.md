STATUS: WAITING-FOR-OVERWATCH

MIGRATIONS: NONE

# VIDSTATE-1 PR b plan: a coach who joined a capture session is put back in it on reload (11E-F3)

PR a (14E-F5) merged as #2641 (d57382d) and its follow-up as #2662 (82d659f). This is the last finding of the lane. The outline below was in the plan on #2641 (OVERWATCH: GO for PR a; "PR b: scripts/ci-classify-paths.mjs joins the allowlist if it is needed"). Base: origin/main `bb32b2d2`.
Rulings checked: docs/current/OWNER_DECISIONS.md (capture session, join code, joined, reload). Nothing rules on recording a coach's join. No CONFLICT.

## Finding at origin/main `bb32b2d2` (OBSERVED): CONFIRMED, not already fixed
- `apps/web/src/server/pilot/captureSessions.ts:251-266` `findMyOpenSession` matches only `created_by_account_id = $2 and state = 'open'` (:259); the comment at :244-246 says a joined phone is not found "because a join is not recorded".
- `apps/web/app/api/pilot/video/capture-session/route.ts:309-324` (`join`): resolves the code (`findOpenSessionByJoinCode`) and returns the session; nothing is written.
- Same route :365-371 (`GET ?mine=1`) calls `findMyOpenSession`; the capture page reads it on load (`app/teach-shadow/capture/page.tsx:369`). A creator is put back; a joiner is not.
- No existing column records a join. `pilot.recording_session_participants` records which athlete a session is of (restricted identity plane), not a coach's device, so it is not reused.

## Fix
Where the join is stored: a NEW table, migration `capture-session-joins`:
```
pilot.recording_session_joins (
  organization_id text not null,
  recording_session_id text not null,
  account_id text not null,
  joined_at timestamptz not null default now(),
  primary key (recording_session_id, account_id),
  foreign key (organization_id, recording_session_id) references pilot.recording_sessions(organization_id, recording_session_id) on delete cascade,
  foreign key (account_id) references pilot.accounts(account_id)
)
index (organization_id, account_id, joined_at desc)
```
Additive; no existing table changes. Holds no athlete, footage or take reference: only which staff account joined which session, and when.

Code:
- `captureSessions.ts`: `recordSessionJoin(organizationId, recordingSessionId, accountId)` upserts the row (`joined_at = now()` on a re-join). `findMyOpenSession` returns the newest OPEN session in the caller's organization that the caller started (`created_at`) or joined (`joined_at`), newest by that time. Still organization-scoped and open-only.
- Capture-session route, `join`: after the existing lookup succeeds (same roles, same organization-scoped code match, same 404 for another gym or a closed session) it records the join for the caller. A join of the caller's own session records nothing new that matters (the created branch already finds it).
- Before the migration is applied: a missing table (`42P01`) is skipped on the write (logged by code only, like the take-marks reads) and the read falls back to today's created-only query. Join and reload behave exactly as today and never 500. Any other error on the join write is also logged and skipped, so a committed lookup never turns into a failed join (the join itself grants nothing).

How it clears:
- Session ending: Finish session closes the session for every phone (`page.tsx` `close`, `closeRecordingSession`). The read returns only `state = 'open'` sessions, so a closed session's join row is never returned. `close` does not touch the new table, so it cannot fail before the migration. Rows go with their session if it is ever deleted (cascade).
- Leaving: there is no separate leave today; Finish is the only way off a session and it ends it. Starting or joining another session is newer and wins the read.

Unchanged: who may create, join, advance, close or mark (same `requireRole(['organization_admin','coach'])`, same organization scoping; the join code stays correlation, not authorization). No new reader: the new table is read only by `findMyOpenSession`, for the caller's own account in the caller's organization. No audit row for a join today; none added (the row is state, not audit). No warnings, no AI, no page change (the page already calls `?mine=1`).

## Files (allowlist)
- `apps/web/src/server/pilot/captureSessions.ts`, `apps/web/app/api/pilot/video/capture-session/route.ts`
- `infra/azure/pilot_slice_postgres_capture_session_joins_migration.sql`, `apps/web/scripts/pilot-apply-capture-session-joins-migration.mjs` (one transaction, `lock_timeout`, `set local search_path to pg_catalog` before its readiness read; readiness reads the table, its columns, primary key, both foreign keys and the index back from the catalog)
- Shared add-a-line files: `apps/web/package.json` (`pilot:apply-capture-session-joins`, `test:migrations:capture-session-joins`), `.github/workflows/apply-migrations.yml` (dropdown, `all`, allow list), `apps/web/src/server/pilot/apiRouteInventory.json` (the two capture-session notes: join now records the caller's join; `?mine=1` also finds a joined session). origin/main merged in before READY.
- Not needed: `scripts/ci-classify-paths.mjs` (infra/azure, src/server/pilot, app/api and scripts/pilot- are already matched) and `migrationDispatchCoverage.test.ts` (it reads the files on disk).
- Tests: `captureSessions.test.ts`, `app/api/pilot/video/capture-session/route.test.ts`, new `apps/web/src/server/pilot/captureSessionJoins.pg.test.ts`, a runner test like `pilot-apply-capture-take-marks-migration.test.ts`.

Size: about 230 changed lines outside tests (migration about 40, runner about 110, captureSessions.ts about 50, route about 10, registrations about 20).

## Tests
Named test: `cd apps/web && npx jest src/server/pilot/captureSessions.test.ts app/api/pilot/video/capture-session/route.test.ts`, with new cases: join records the caller's join; `?mine=1` returns a session the caller joined; a newer start wins over an older join and the reverse; a missing table on the write is skipped and the join still answers 200; a missing table on the read falls back to created-only. Negative control: the new cases against origin/main's source.
Real database (CI pg, and run here on embedded Postgres): `captureSessionJoins.pg.test.ts` applies the migration through the runner (twice, idempotent), then: a joiner's reload finds the session; a closed session is not found; another organization's session is never found (code and id); a coach in another gym cannot join by code (404 as today, no row written); the row cascades with its session.

## Collisions (checked against every open PR's files, 2026-12-12)
No open PR touches `captureSessions.ts`, the capture-session route, `teach-shadow/capture` or `recording_session*`. Shared registration files only, as allowed.

## Questions
None. Checked, not answered in (and not needed): OWNER_DECISIONS.md, CLOUD_LANE_RULES.md, this brief, OVERWATCH comments on #2641 and #2662.
