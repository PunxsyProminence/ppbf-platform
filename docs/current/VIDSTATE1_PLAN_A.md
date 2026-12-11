STATUS: WAITING-FOR-OVERWATCH

MIGRATIONS: NONE (this plan PR). PR b names one: `capture-session-joins`.

# VIDSTATE-1 plan: video capture and analysis state lost on reload (11E-F3, 14E-F5)

Read first: docs/current/CLOUD_LANE_RULES.md and AGENT_KERNEL.md on main. Base: origin/main `cc8384a`.
Rulings checked: docs/current/OWNER_DECISIONS.md searched for capture session, join code, joined, escalate/escalation. Nothing rules on recording a coach's join or on reading a Film Study escalation back. No CONFLICT.

## Findings at origin/main `cc8384a` (OBSERVED)

### 11E-F3: CONFIRMED. A coach who joined someone else's session is not put back in it after a reload.
- `apps/web/src/server/pilot/captureSessions.ts:240-266` `findMyOpenSession`: matches only `created_by_account_id = $2 and state = 'open'` (:262). The comment at :244-246 says "A phone that merely joined is not found here, because a join is not recorded". (The brief cited :243-246.)
- `apps/web/app/api/pilot/video/capture-session/route.ts`, `action === 'join'` (about :330-345): looks up the session by code (`findOpenSessionByJoinCode`) and returns it. Nothing is written.
- `GET ?mine=1` (same route, about :388-396) calls `findMyOpenSession`. The capture page reads it on load (`app/teach-shadow/capture/page.tsx:369`). So a creator is put back in their session and a joiner is not.
- No existing column or table records a join. `pilot.recording_session_participants` (capture-participants migration) records the athlete a session is of, not a coach device, so it cannot be reused.

### 14E-F5: CONFIRMED. After a reload, a proposal that was already escalated offers Escalate again.
- `apps/web/app/coach/video-analysis/page.tsx:313-316`: `escalatedProposals` is React state ("Proposals filed during this visit"). It is set only after a successful POST (:633). (The brief cited :278-281 and :523.)
- :1275 shows the Escalate control when `!escalatedProposals[p.proposal_id]`. After a reload the state is empty, so Escalate shows again. (The brief cited :1165.)
- The server already stores the escalation: `POST /api/pilot/compliance/violations` writes `details = { source: 'film_study_proposal', proposal_id }` (`src/server/pilot/compliance.ts:295`). A second filing under the SAME rule is already refused with 409 (`compliance.ts:321`, route :197-199), but a filing under a DIFFERENT rule is allowed (`compliance.ts:35`), and the page never reads any of this back. So no new store is needed: the fix reads the existing rows.

Neither finding is already fixed on main.

## Split (two PRs, in order; each its own draft PR and GO)

### PR a: 14E-F5 (no migration). About 70 changed lines outside tests.
Fix:
- `compliance.ts`: new read `listFilmStudyProposalEscalations(organizationId, proposalIds)`: for the given proposal ids, the violations in this organization with `details->>'source' = 'film_study_proposal'`, returning per proposal the rule name and severity of each filing (oldest first). Organization-scoped; reads no other column.
- `app/api/pilot/shadow/film-study/proposals/route.ts` GET: after the existing list (already filtered to athletes the reader may reach, unchanged), adds `escalations: [{ rule_name, severity }]` to each proposal. Roles, filter and row limit unchanged.
- `page.tsx` (escalate hunks only): seeds `escalatedProposals` from `p.escalations` when proposals load, so the row says "Filed as a compliance violation under ..." and Escalate is not shown. A 409 "already filed" from the POST also marks the row escalated instead of showing an error.
Readers (OBSERVED): the proposals GET admits coach, organization_admin, admin for athletes `accessibleAthleteIds` admits (`src/server/pilot/access.ts:457-468`: the whole gym for coach and admin). The violations GET already admits the same roles and, with `athlete_id`, any athlete `assertActorCanAccessAthlete` admits (`app/api/pilot/compliance/violations/route.ts:42,47-49`). A violation from a proposal is filed against that proposal's own athlete and video (route :146-153). So nobody new reads a violation, and only rule name and severity travel. INFERRED: no new reader. Reviewer 2 checks this.
Not touched: `app/api/pilot/compliance/violations/route.ts` (held by COACHREACH-1 #2609). No role, gate, audit row or warning change. No AI.
Files: `apps/web/src/server/pilot/compliance.ts`, `apps/web/app/api/pilot/shadow/film-study/proposals/route.ts`, `apps/web/app/coach/video-analysis/page.tsx` (escalate hunks), their tests (`compliance.test.ts`, `app/api/pilot/shadow/film-study/proposals/route.test.ts`, `app/coach/video-analysis/page.test.tsx`, `complianceFilmStudyFiling.pg.test.ts`).
Named test: `cd apps/web && npx jest app/coach/video-analysis/page.test.tsx app/api/pilot/shadow/film-study/proposals/route.test.ts`, with new cases "a proposal the server says is escalated shows Filed and no Escalate" and "GET returns each proposal's escalations". Negative control: the new cases fail against origin/main's source.

### PR b: 11E-F3 (one migration). About 250 changed lines outside tests (migration and runner about 110 of them).
Where the join is stored: a NEW table, migration `capture-session-joins`:
`pilot.recording_session_joins (organization_id, recording_session_id, account_id, joined_at)`, primary key `(recording_session_id, account_id)`, composite foreign key `(organization_id, recording_session_id)` to `pilot.recording_sessions` on delete cascade, `account_id` to `pilot.accounts`. Additive; no existing table changes.
Fix:
- `captureSessions.ts`: `recordSessionJoin(organizationId, recordingSessionId, accountId)` upserts the row (`joined_at = now()` on re-join). `findMyOpenSession` returns the newest open session the caller either started (`created_at`) or joined (`joined_at`), still organization-scoped and `state = 'open'`.
- Capture-session route, `join` action: after the existing lookup succeeds (same roles, same organization-scoped code match, same 404), it records the join. Who may join is unchanged.
- Before the migration is applied: a missing table (`42P01`) is skipped on the write and the read falls back to today's created-only query, so join and reload behave as today and never 500.
How it clears:
- Session ending: Finish session closes the session for every phone (`page.tsx:876`, `closeRecordingSession`). The read only returns `state = 'open'` sessions, so a closed session's join row is never returned. `close` does not touch the new table, so it cannot fail before the migration.
- Leaving: there is no separate "leave" today; Finish is the only way off a session and it ends it. Starting or joining another session is newer and wins the read.
Readers: the new table is read only by `findMyOpenSession`, for the caller's own account. No audit row today for a join; none added (the row is state, not audit).
Files: `captureSessions.ts`, `app/api/pilot/video/capture-session/route.ts`, `infra/azure/pilot_slice_postgres_capture_session_joins_migration.sql`, `apps/web/scripts/pilot-apply-capture-session-joins-migration.mjs` (pins `set local search_path to pg_catalog` before its readiness read), the shared registration lines (`apps/web/package.json`, `.github/workflows/apply-migrations.yml`, `migrationDispatchCoverage.test.ts`, `scripts/ci-classify-paths.mjs` if needed), tests (`captureSessions.test.ts`, the capture-session `route.test.ts`, new `captureSessionJoins.pg.test.ts`).
Named test: `cd apps/web && npx jest src/server/pilot/captureSessions.test.ts app/api/pilot/video/capture-session/route.test.ts` (new cases: join records the row; `?mine=1` returns a joined session; a closed one is not returned; missing table falls back), plus the pg suite in CI. Negative control against origin/main's source.

## Collisions (checked against every open PR's file list, 2026-12-11)
Only overlap near this lane: COACHREACH-1 #2609 holds `app/api/pilot/compliance/violations/route.ts` and its test. This plan does not touch them. No open PR touches `captureSessions.ts`, the capture-session route, `teach-shadow/capture`, the video-analysis page, the film-study proposals route, `shadowFilmStudyProposals.ts` or `compliance.ts`.

## Footage of minors
No change to who can see, join, cut or escalate footage; no new reader; audit rows as today; no new warnings; no AI.

## Questions
None. Checked, not answered in (and not needed): OWNER_DECISIONS.md, CLOUD_LANE_RULES.md, this brief.
