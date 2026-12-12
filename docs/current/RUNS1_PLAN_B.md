# RUNS-1 PR b plan: a finished run records which blocks were done (26C-F2), and a fix to PR a (Codex P2 on #2647)

Read-only plan. Re-checked at origin/main after PR a merged as `7fa8dc2`. Overwatch's answer on #2647: option A. `SessionScriptLiveDelivery.tsx` (the finish-form hunk only) and `app/api/pilot/session-scripts/runs/[runId]/route.ts` (the finish-body hunk only) join the allowlist. The `session_run_blocks_done` table and its migration are accepted.

## Confirmed at origin/main (OBSERVED)

- **26C-F2 CONFIRMED.** A finished run keeps only a typed count.
  - `src/server/pilot/sessionScriptRuns.ts` `FINISH_SQL` writes `blocks_completed = coalesce($4, blocks_completed)` and nothing about which blocks (in `settleRun`).
  - The finish form is `components/SessionScriptLiveDelivery.tsx:1174` (`blocksCompleted` state), `:1230-1240` (sent as a typed whole number) and `:1701-1703` (the "Blocks completed" box).
  - The route reads it at `runs/[runId]/route.ts:320-321` (`optionalNonNegativeInt(record.blocks_completed)`).
  - `FinishedSessions.tsx` shows only the count.
  - Skipping a block is normal (`sessionScriptRuns.ts`, the comment above `moveSessionScriptRunCursor`).
- **PR a follow-up (Codex P2 on #2647, OBSERVED).** `app/coach/session-scripts/page.tsx` `planSaved` (and the review/bring-back answers) increment `openSeq`.
  - That drops a history read still in flight for the same plan.
  - For the `unchanged` and `updated` outcomes nothing restarts it, so "Past deliveries" stays on "Loading past deliveries..." until the plan is reopened.
  - This is a regression added by PR a.

## Fix

### 0. PR a follow-up (small, first commit)
One helper in `session-scripts/page.tsx`: whenever a save, review or bring-back answer takes over the panel, it increments `openSeq`, clears the past-version mark, and starts the history read again for the plan now shown, under the new sequence. So a superseded read is still dropped and the panel never waits on a read nobody will answer. Test: an edit saved as `updated` while the history read is held open ends with the history shown, not "Loading".

### 1. Storage: one new table (migration)
- `infra/azure/pilot_slice_postgres_session_run_blocks_done_migration.sql`:
  - **Table:** `pilot.session_run_blocks_done (organization_id text, run_id text, block_id text, primary key (organization_id, run_id, block_id))`.
  - **Keys:** composite foreign keys to `pilot.session_script_runs (organization_id, run_id)` and to `pilot.session_script_blocks (organization_id, block_id)`. Block rows are never deleted (a removal makes a new version), so the foreign key never blocks an edit.
  - **No athlete column**, so it is not a child's record. It is the gym's record of what was taught.
- **Runner:** `scripts/pilot-apply-session-run-blocks-done-migration.mjs`, on the pattern of `pilot-apply-session-run-athletes-migration.mjs`:
  - transaction and lock timeout;
  - `set local search_path to pg_catalog` before the readiness read;
  - readiness checks on the table, the primary key and both foreign keys, refusing a database where it never ran;
  - a re-apply is a no-op.
- **Registrations** (shared add-a-line files, origin/main merged in before READY): `apps/web/package.json` (`pilot:apply-session-run-blocks-done`, `test:migrations:session-run-blocks-done`), `.github/workflows/apply-migrations.yml` (both lists), `migrationDispatchCoverage.test.ts` (prerequisites `session-scripts`, `session-run-state`), `scripts/ci-classify-paths.mjs` if a new pg suite needs it.
- `MIGRATIONS: session-run-blocks-done`.

### 2. Write: only at finish, in the finish transaction
- **What `settleRun` gains:** `settleRun` (`sessionScriptRuns.ts`) takes an optional `blocksDone: string[]`. In the same transaction as `FINISH_SQL`, and only when the run was live (the existing `run_state = 'in_progress'` condition), it:
  - checks every id is a block of the run's own script (`script_id` on the run row, inside the organization). Otherwise `SESSION_RUN_BLOCK_NOT_IN_SCRIPT` 422 (the same code and status the existing advance refusal uses) and nothing is settled;
  - inserts one row per id;
  - writes `blocks_completed = cardinality(blocksDone)`.
- **When `blocks_done` is not sent** (a plain session, a plan that could not be read on the console, an old client), nothing changes: the typed count is kept as today.
- **Request rules:**
  - Sending both `blocks_done` and `blocks_completed` is a 400.
  - Sending `blocks_done` for a plain run is a 409.
  - Duplicate ids are a 400.
- **Immutability:** a settled run stays immutable. Nothing writes the table after finish, and no update or delete path is added. The keyed (request-key) finish goes through the same `settleRun`, so a replay writes nothing twice.
- **Route** (`runs/[runId]/route.ts`, finish-body hunk only): `blocks_done` joins `FINISH_OPTIONAL_FIELDS`. The route validates an array of at most 200 non-empty strings and passes it through. Roles and gates are unchanged (`RUN_ROLES`, own live run).

### 3. Finish form: the coach ticks which blocks were done (default all)
- **Ticks** (`SessionScriptLiveDelivery.tsx`, the settle-panel hunk only): when the plan's blocks are on screen (`detail.blocks`), the "Blocks completed" number box is replaced by a list of the blocks in running order. Each is a checkbox labelled with the block's window and label, all ticked by default.
  - The panel says "Untick any block that was not done."
  - `blocks_done` is sent as the ticked ids, and the count the coach sees is the number ticked.
  - Unticking every block is allowed. It sends `[]` and records 0 blocks done, a real statement the coach made.
- **No plan on screen:** with a plain session, or a plan that failed to load on this console, the typed box stays exactly as today, so nothing is made up.
- **Tap floor:** the 55px tap floor holds on the checkboxes (`--tap`).

### Readers
Nothing else reads the new table in this PR (checked by grep at build time and recorded in the PR). The count already shown in `FinishedSessions` and the plan's "Past deliveries" now comes from the ticks for new runs. Showing which blocks is left for a later item if Overwatch wants it.

## Allowlist (PR b)
- `apps/web/app/coach/session-scripts/page.tsx` (fix 0 only) and its test (`pastVersion.test.tsx`)
- `apps/web/src/server/pilot/sessionScriptRuns.ts` (`settleRun`, finish input type), `sessionScriptRuns.pg.test.ts` or a new `sessionRunBlocksDone.pg.test.ts`
- `apps/web/app/api/pilot/session-scripts/runs/[runId]/route.ts` (finish-body hunk), its route test
- `apps/web/components/SessionScriptLiveDelivery.tsx` (settle-panel hunk), its test
- `infra/azure/pilot_slice_postgres_session_run_blocks_done_migration.sql`, `apps/web/scripts/pilot-apply-session-run-blocks-done-migration.mjs`, the migration pg test
- shared registration lines: `apps/web/package.json`, `.github/workflows/apply-migrations.yml`, `migrationDispatchCoverage.test.ts`, `scripts/ci-classify-paths.mjs` if needed
- this plan file

The open-PR file check is run again before the first build push. None of these files is in another open PR today, apart from the shared add-a-line registration files.

## Test (pass/fail), named
- **jest:** `cd apps/web && npx jest app/coach/session-scripts/pastVersion.test.tsx "app/api/pilot/session-scripts/runs/\[runId\]" components/SessionScriptLiveDelivery` with new cases:
  - the fix-0 history case;
  - the route accepts `blocks_done`, refuses both fields together, a non-array, duplicates and a plain run;
  - the form shows a ticked box per block, sends the ticked ids, sends `[]` when all are unticked, and keeps the typed box when there is no plan.
- **pg:** `npm run -s test:migrations:session-run-blocks-done` (real Postgres):
  - the runner refuses an unmigrated database and accepts a migrated one, and a re-apply is a no-op;
  - finish with `blocks_done` stores the rows and sets `blocks_completed`;
  - a block of another script or another organization is refused and nothing settles;
  - a second finish (not live) writes nothing.
- **Negative control:** the same new cases against origin/main's source; the output goes in the PR.

## Size
About 380 changed lines outside tests: migration about 60, runner about 160, registrations about 6, server about 50, route about 20, form about 70, fix 0 about 15. Most of it is the runner, which copies the repo pattern. If it lands over 400, I'll say so in the PR.

## Rules kept
- **Roles and gates:** no role, gate or route permission changes. Only the run's own coach finishes it (unchanged).
- **Data:** no athlete data, so no consent or privacy tier change. No audit row changes.
- **Product:** no new warning. No AI.
- **Immutability:** a settled run stays immutable apart from what the finish step records.

## Questions
None. Overwatch has answered the file question on #2647 (option A). The checkbox wording is mine.
