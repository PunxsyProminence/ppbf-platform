# COACHNEED-1 PR c plan: staff mark a barrier report handled, and it leaves the needs-you count (23B-F5, use)

Read-only plan. Base: origin/main `bb32b2d`. PR b (#2629, the table `pilot.barrier_report_handled_marks`) merged as `fd73949`. The undo and history rules 1-7 were approved on #2629 (comment 7630899003): marks are gym-wide; any current reader may take back; ended marks are kept; audit in the same transaction; staff name only; families see nothing new.

## 23B-F5 at origin/main: still open (OBSERVED in code)

- `apps/web/src/server/pilot/intake.ts:1106` `listAthletesWithBarrierReports` and `:1125-1157` `listBarrierReports`: every barrier report, newest first, no handled state.
- `apps/web/app/api/pilot/coach/barrier-reports/route.ts:22` GET only; `:55` returns all reports.
- `apps/web/components/CoachWorkspace.tsx:2870` puts every report in the pager; `:2971` `count: barrierReports.length`; `:3265` the panel; `:3309-3333` each report has no handled state or control.
- Nothing in app code reads or writes `pilot.barrier_report_handled_marks` yet (grep: only `privacyTiers.ts:852`).

## Fix

1. **`src/server/pilot/barrierReportHandledMarks.ts` (new)**, on the `reachedOutMarks.ts` pattern:
   - `setBarrierReportHandled(client, { actor, role, noteId, athleteId, handled })`:
     - It locks the current mark row first (`for update`).
     - `handled: true` inserts a current mark, or answers "already handled" with no new row.
     - `handled: false` ends the current mark with `cleared_kind 'taken_back'` (any current reader may take back anyone's mark, rule 2), or answers "not handled".
     - Each write writes one `pilot.audit_events` row in the same transaction: `entity_type 'barrier_report_handled_mark'`, event `create` / `update` with `action: 'clear'`, details `{ athlete_id, note_id }`, `shadow_mirror: false`. A failed audit write leaves no mark.
   - `readCurrentHandled(organizationId, noteIds)`: per report, the current mark's time and marker account id, for the GET.
2. **Who may mark (a permission line, named here for approval):** `POST /api/pilot/coach/barrier-reports`, body `{ note_id, handled }` (only those two fields, as the stopped-coming PUT).
   - Gate: `requirePrincipal` + `requireRole(DECISION_LOOP_ROLES)`, the GET's own role set.
   - The report is then looked up by `(organization_id, note_id)` among `BARRIER_NOTE_TYPES` (404 otherwise), and `assertActorCanAccessAthlete` runs for its athlete. These are exactly the report's readers today.
   - Inside the transaction, `lockStaffMembership` (`sessionStaffNotes.ts:181`) must return an active staff membership in this gym, account active and not deleted; that role is stored as `marked_by_role`. This closes the #2629 reviewers' point that the database alone accepts any account as marker.
3. **GET** gains `handled: { at, by_name } | null` per report.
   - `by_name` comes through `getStaffAuthorName` (`achievements.ts:353`): a staff name or the office floor, never an account id (OD-2026-10-06-025).
   - `listBarrierReports` orders open reports first, then handled, each newest first. Up to the limit, the count of open reports is exact; past it, the count is a floor ("n+").
4. **`CoachWorkspace.tsx`, barrier panel and needs-you hunk:**
   - Each report shows **Mark handled** (`ArmedButton`, the armed second press used for escalations) or, when handled, "Handled by <name>, <gym time>" with **Take back**.
   - A refused or failed write says so and keeps the report as the server holds it.
   - The needs-you count and pager take **open** reports only; a handled report stays listed in the panel.
   - Families see nothing new: no family read of barrier reports exists (`passbook.ts:88`, `:120`, `:172`).
5. **Registration lines:** `apiRouteInventory.json` (POST row; GET row notes), `privacyTiers.ts` (the table's readers), and `scripts/ci-classify-paths.mjs` `PG_SUITE_DEPENDENCIES` if a pg suite reaches the new module.
6. **Tests:**
   - `barrierReportHandledMarks.pg.test.ts` (real Postgres; these suites run in this container, one per process): mark, already handled, take back by another coach, mark again, audit row in the same transaction, a failed audit leaves nothing, a marker with no active membership in this gym refused, a cross-gym note id refused.
   - A route test, with the real-gate variant as on #2602: roles, 404 for a non-barrier note, the per-athlete gate, body validation.
   - A writers convention test (only the module and the route touch the table; `reachedOutMarksWriters.convention.test.ts` pattern).
   - CoachWorkspace tests: the count drops after a mark, Take back restores it, a failed write says so.

Not changed: who reads a barrier report, the guardian's report form, `barrierAttendance.ts` (board figures count every report), the needs-you notes (PR a). No new warning; no AI; no migration.

## Allowlist, test, size

- Files:
  - `src/server/pilot/barrierReportHandledMarks.ts` (new);
  - `app/api/pilot/coach/barrier-reports/route.ts` (+ POST);
  - `src/server/pilot/intake.ts` (`listBarrierReports` only);
  - `components/CoachWorkspace.tsx` (barrier panel and the barrier lines of the needs-you hunk);
  - the registration lines above;
  - tests for each.
- Named test: `cd apps/web && npm run -s test:migrations:barrier-report-handled-marks-use` (the new pg suite, added to `test:migrations`) plus `npx jest app/api/pilot/coach/barrier-reports components/coachWorkspaceBarrierHandled.test.tsx`. Negative control: the same suites fail against origin/main (no module, no POST, no control).
- Size: about 390 changed lines outside tests (module ~150, route POST ~70, list ~30, CoachWorkspace ~110, registrations ~30).

## Collisions (open PRs' file lists read by REST at plan time)

- **#2671** (RESTRICT-1 PR a, draft) changes `CoachWorkspace.tsx` at the needs-you items, feeds and counts (`@@ -2811`, `-2834`, `-2904`, `-2948`) and `CoachNeedsYouStrip.tsx` (`@@ -292`, the all-clear line). That is the same hunk PR c changes for the barrier count.
- **#2663** (SESSNOTE-1 PR b, draft) changes `CoachWorkspace.tsx` at `@@ -2501`, `-2568` (the session note panel), `-2896` (the shared-note item) and `-4264`. These are not PR c's lines, but they are close to the needs-you hunk.
- Shared add-a-line files: `apiRouteInventory.json` (#2597, #2640, #2658, #2664, #2669) and `privacyTiers.ts` (#2664). Merged from origin/main before READY, keeping both sides.

## Questions

- QUESTION FOR App Overwatch (collision): PR c changes the barrier lines of the `CoachWorkspace.tsx` needs-you hunk that #2671 also changes.
  1. **A (Recommended):** build PR c after #2671 merges, from main then.
  2. **B:** build now, and the second to merge resolves the hunk, keeping both.
- QUESTION FOR App Overwatch (retention row): `docs/DATA_RETENTION.md` has a row for `pilot.athlete_reached_out_marks` (`:62`) and none for `pilot.barrier_report_handled_marks`.
  1. **A (Recommended):** add one matching row in PR c: period not yet ruled; leaves with its report or athlete by cascade; an account delete clears the id.
  2. **B:** leave it to the retention owner.

Checked, not answered in: OWNER_DECISIONS.md (barrier, handled, retention row), #2629's comments (rules 1-7; DATA_RETENTION was raised there and not answered), CLOUD_LANE_RULES.md, the COACHNEED-1 brief.
