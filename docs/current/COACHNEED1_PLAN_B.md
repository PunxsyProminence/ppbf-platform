# COACHNEED-1 PR b plan: a handled barrier report leaves the needs-you count (23B-F5)

Read-only plan. Base: origin/main `bd78b21` (PR a merged as `59656c6`). Storage answered **A** by Overwatch on #2602 (comment 7624776511).

## 23B-F5 at origin/main: confirmed (OBSERVED in code), not already fixed

- `apps/web/src/server/pilot/intake.ts:1106-1115` `listAthletesWithBarrierReports` and `:1125-1157` `listBarrierReports`: every barrier report on file (`BARRIER_NOTE_TYPES`, `:1083`), newest first, no state.
- `pilot.coach_observations` (`infra/azure/pilot_slice_postgres.sql:461-472`): no handled or status column.
- `apps/web/app/api/pilot/coach/barrier-reports/route.ts:22`: GET only; `:55` returns all of them.
- `apps/web/components/CoachWorkspace.tsx:2861` puts each report in the pager; `:2962` `count: barrierReports.length`; `:3256` the Family Barrier Reports panel, `:3300` its list. No handled state anywhere, so a handled report never leaves the count.
- Families never read a barrier report back (`src/server/pilot/passbook.ts:88`, `:120`, `:172` exclude both barrier types; `app/api/pilot/parent/barrier-report/route.ts` has POST only), so a handled mark is staff-only by construction.

## Storage (answered A on #2602): `pilot.barrier_report_handled_marks`, on the `athlete_reached_out_marks` pattern

Columns: organization_id, mark_id uuid, note_id uuid, athlete_id, marked_by_account_id (FK accounts, on delete set null), marked_by_role (coach | organization_admin | admin), marked_at, cleared_at, cleared_by_account_id (FK accounts, on delete set null), cleared_kind ('taken_back' only). No free text for any age.

- FK `(organization_id, note_id, athlete_id)` to `pilot.coach_observations` over the existing unique index `uq_pilot_coach_observations_org_note_athlete` (`infra/azure/pilot_slice_postgres_family_message_reads_migration.sql:56`), on delete cascade.
- Partial unique index: one current (uncleared) mark per report.
- Guard trigger:
  - A mark names who made it, starts current, and takes the database's time.
  - The one change is its end (a take-back), once, naming who, at the database's time; nothing undoes or relabels an end.
  - The account FKs' SET NULL is the only other update.
  - No delete unless the report row is gone (cascade from the report, its athlete or the gym).
  - Insert refused unless the report's `note_type` is `home_barrier` or `transportation_barrier`.

## Undo and history rules (Overwatch: "Put undo and history rules in PR b's plan")

1. **Mark handled:** any staff member who can read the report today (DECISION_LOOP_ROLES + `assertActorCanAccessAthlete`) marks it. One mark for the report, gym-wide, not per coach. A second mark while one is current is refused as "already handled" (no new row).
2. **Take back:** the same readers may take back a current mark, including one made by someone else, as on the reached-out marks (Q4 A, #2163). The row stays with `cleared_at`, `cleared_by_account_id` and `cleared_kind = 'taken_back'`. The report returns to the count.
3. **Mark again after a take-back:** a new row. Every ended mark is kept.
4. **Audit:** each mark and take-back writes one `pilot.audit_events` row (`entity_type 'barrier_report_handled_mark'`, event `create` or `update` with `action: 'clear'`, details `{ athlete_id, note_id }`, `shadow_mirror: false`), in the same transaction, as `reachedOutMarks.ts` does. A failed audit write leaves no mark.
5. **Account deleted:** its id goes NULL on the mark; the mark keeps its time and role.
6. **Report, athlete or gym deleted:** the marks go with it (cascade); otherwise a mark is never deleted.
7. **What the coach sees:** a handled report stays listed in Family Barrier Reports with "Handled" and the gym time (staff name only, OD-2026-10-06-025, no account id). It leaves the needs-you count and pager. Families see nothing new.

## Proposed split (about 400 lines each outside tests; the precedent's SQL plus runner is 400 lines)

- **PR b (schema):**
  - the migration SQL and its runner, with `set local search_path to pg_catalog` before the readiness read, as the brief requires (as `scripts/pilot-apply-coach-doctrine-entries-migration.mjs:100` does; the reached-out runner does not);
  - `package.json` `pilot:apply-*` and `test:migrations:*` lines, `apply-migrations.yml` lines, `migrationDispatchCoverage.test.ts`;
  - a migration pg test, a schema-ownership test (the column list is pinned, so no text column can be added quietly), and a `privacyTiers.ts` entry.
  - MIGRATIONS: `barrier-report-handled-marks`. Overwatch applies it; nothing reads it yet.
- **PR c (use):**
  - `src/server/pilot/barrierReportHandledMarks.ts` (mark, take back, read current; audited; row-locked);
  - `POST /api/pilot/coach/barrier-reports` with `{ note_id, handled: true|false }`, same gate as its GET; the GET gains `handled: { at, by_name } | null`;
  - `listBarrierReports` returns open reports first, so the count of open reports is exact up to the limit and says "n+" past it;
  - `CoachWorkspace.tsx` barrier panel (Mark handled with the armed second press; Take back) and needs-you count/pager open-only;
  - a writers convention test, pg tests and component tests.
  - **Permission lines named for approval:** the new POST (DECISION_LOOP_ROLES + per-athlete gate, the GET's readers).

## Checked at plan time
- `dataDeletion.ts` and `privacyLeftoversCheck.pg.test.ts` name no table hanging off `coach_observations` (grep); marks go by cascade with their report. PR b's migration pg test proves the cascade.
- `barrierAttendance.ts` (BARRIER-1a board figures) counts every report, handled or not: unchanged.
- Open PRs (file lists by REST): only the shared add-a-line files overlap (#2597, #2609, #2619, #2620, dependabot on `package.json`; `apply-migrations.yml`, `apiRouteInventory.json`, `migrationDispatchCoverage.test.ts`). Merged from origin/main before READY, keeping both sides.
- `PG_SUITE_DEPENDENCIES` (`scripts/ci-classify-paths.mjs:87`): the new module is added there in PR c if a pg suite reaches it.

## Rules that stay
Who reads a barrier report is unchanged (minors' family reports keep exactly today's readers: DECISION_LOOP_ROLES + `assertActorCanAccessAthlete`). No new warning; no AI. The report row is never changed. Migrations only by Overwatch.

## Named tests
- PR b: `cd apps/web && npx jest --runTestsByPath src/server/pilot/barrierReportHandledMarksSchemaOwnership.test.ts` here; the migration pg test (`test:migrations:barrier-report-handled-marks`) runs in CI's pg shards (no Postgres in this container). Cases: a mark on a non-barrier note refused; a second current mark refused; a take-back keeps the row; no undo of an end; no delete while the report exists; cascade with the report; account delete clears the name only; runner refuses a database missing a rule.
- Negative control: the same suites fail against origin/main (no table, no runner).

## Questions
None. Checked, not answered in: OWNER_DECISIONS.md (barrier, handled), this brief, #2602's comments (storage A; undo and history rules asked for here).
