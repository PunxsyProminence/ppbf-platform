# IMPORT-1 PR a plan: the approval contract of the content importer (27A-F2, 27A-F3, 27A-F6)

Lane IMPORT-1, started by App Overwatch on 2026-12-11 from REVIEW-3P round 27.
Read-only plan; nothing is built before "OVERWATCH: GO". CI below means
`apps/web/src/server/pilot/contentImport`. Line numbers are at origin/main
`cc8384acecea13a055b9c0117415f427103bd1de` (the brief's were at 84c806f5).

## Findings re-checked at origin/main cc8384a (OBSERVED, read in code)

### 27A-F2 CONFIRMED: the plan hash leaves out the child ids apply writes
- `CI/canonical.ts:28` `EXCLUDED_ROLES` holds `'child_id'`, so a child id is not in the unit content hash (`unitContentHash`, :117-127).
- `CI/datasets/templateScriptVersions.ts:433-446` `assignWriteIds`: a new lineage keeps the child id its file gives (:441-443, on purpose); the ids are kept on the plan state, not on the `UnitPlan`.
- `CI/plan.ts:96-118` `computePlanHash` hashes the unit's outcome, both content hashes, versions, `retires`, `heldBy` and the blocking findings. No id apply writes is in it.
- `CI/apply.ts:111-123` re-plans under lock and compares only that hash, then writes `item.childIds` (`templateScriptVersions.ts:808-814`).
- So: check a new template with item id X, then apply the same files with X changed to Y and the check's plan_hash: the hash matches and Y is written. Only a crafted API call reaches it: the page clears the plan when the files change.
- Same engine serves workout templates, session scripts and training tracks (`datasets/trainingTracks.ts` builds on it), so all three are covered by one fix.

### 27A-F3 CONFIRMED: the plan hash does not bind the drill version a step is written with
- `CI/datasets/templateScriptVersions.ts:753-761`: apply reads `drillLineageHeads` at apply and writes each step's drill as the lineage's head then (:819). On purpose for a drill this same import revises or adds (:753-755; stays).
- Nothing in the plan records which drill version a step would get, so `computePlanHash` (`CI/plan.ts:96-118`) cannot move when a drill the package does not carry is revised between check and apply. `CI/apply.ts:92-101` locks only the package's own keys (drills only when the package carries the drill file).
- `CI/referenceSetsDb.ts:94` (the validator's drill reference set, read at plan) is read-only context; not changed.

### 27A-F6 PARTLY CONFIRMED: re-check after a browser import, and the minted ids
- `CI/validate.ts:582-597` (message at :594): a `new:<short-name>` whose minted id the gym already holds is refused `minted_id_exists` ("To revise that item keep its id instead of new:"). After a successful import, re-checking the same files hits exactly this for every new item. The message does not say the likely why (these files were already imported).
- `CI/prepare.ts:26-30, 274-291, 358-360`: the CLI path rewrites the hand-off files with the minted ids (`packageRewrites`); `rewrittenPackageFile` is not exported and the browser route does not call it.
- `app/api/pilot/admin/content-import/route.ts:76-104`: the apply answer carries the plan, ids of the import and audit row, `written`, but no minted ids and no rewritten files.
- Not confirmed as stated: the page DOES show a minted id, beside its `new:` name, in each plan line (`app/admin/content-import/page.tsx:157-160` `unitName`, from `package_key`), and the plan stays on screen after Apply (:252). What is missing is a clear list of the new ids after the import and the files rewritten with them.
- `CI/aiPrompt.ts:90-91` already tells the assistant to use "the existing id, exactly as given, when I say I am changing a workout that is already loaded". No change planned there.

## Fix, per finding

### 27A-F2
- `assignWriteIds` also records on the unit a `writeIdsSha256`: sha256 of the version id it writes and, per child file, the sorted list of `[child id, canonical row]` pairs (canonical.ts `canonicalRow`, so a reordered file with the same ids is the same write, and the same id moved to a different row is not).
- `computePlanHash` adds it only when set (the existing `retires` / `heldBy` pattern), so every other dataset's hash is unchanged.
- Result: a changed child id after approval makes the re-plan hash differ and apply refuses `STALE_PLAN`, writing nothing.

### 27A-F3
- `plan.ts` passes the engines, in dependency order, the set of drill lineages the drill-library plan will write (new / new_version), the way it already passes `held`.
- The versioned engine, for each unit it will write, pins every step's drill lineage that this import does NOT write to the head `drill_id` it reads at plan (`drillLineageHeads`), records the sorted pins on the unit, and `computePlanHash` adds them when set.
- Apply: a pinned lineage is written with its pinned id, and if the head read at apply is no longer that id it refuses `STALE_PLAN` (closes the gap between the re-plan and the write). A drill this import revises or adds is still resolved at apply, unchanged.
- Result: a drill outside the package revised between check and apply makes the re-plan hash differ, so apply refuses as a changed plan.

### 27A-F6
- `prepare.ts`: export a small `packageRewritesFor(files, minted)` built on the existing `rewrittenPackageFile` (no change to what the CLI does).
- `plan.ts` keeps the validator's `minted` map on `PlannedImport`; `apply.ts` returns it on `ApplyResult` (no change to `ImportPlan`, so `upload.ts` `planView`, held by IMPORTVIEW-1, is untouched).
- Route (commit only, and only when the import wrote something): the answer adds `minted: [{kind, from, to}]` and `rewritten_files: [{name, text}]` for the uploaded files that change.
- Page (the result block after Apply only): lists "New ids" (`new:foo -> wtp_...`), offers each rewritten file for download under its uploaded name, and a "Check again with these files" button that swaps them in. No preview, counts or prompt hunk touched (IMPORTVIEW-1).
- `validate.ts` `minted_id_exists` message (words only): says why (the gym already holds the item this name mints; if these files were imported already, that import made it) and what to do (use the files the import offered back, or write the minted id in place of `new:...` to revise it; a different item needs a different name). Same code, still blocking, no new warning.

## Allowlist (PR a)
CI `canonical.ts` (read; no change expected), `plan.ts`, `apply.ts`, `validate.ts` (the one message), `prepare.ts` (one export), `datasets/index.ts` (two optional `UnitPlan` fields, the `written` pass-through type), `datasets/templateScriptVersions.ts`, `app/api/pilot/admin/content-import/route.ts` (commit answer only), `app/admin/content-import/page.tsx` (the after-Apply result block only), and their tests: `src/server/pilot/contentImportTemplatesScripts.pg.test.ts`, `app/api/pilot/admin/content-import/route.test.ts`, `app/admin/content-import/page.test.tsx`, and any CI unit test pinning the changed message. Not touched: `upload.ts`, `aiPrompt.ts`, `lineage.ts`, `referenceSetsDb.ts`, `workoutTemplates.ts`, `sessionScriptAuthoring.ts`, any role, gate or audit write. No open PR lists any of these files (checked every open PR's file list via the GitHub API on 2026-12-11).

## Named test
`cd apps/web && npm run test:migrations:content-import-templates-scripts` (embedded Postgres), with new cases:
1. a new template checked with item id X, applied with X changed to Y and the old plan_hash: `STALE_PLAN`, nothing written;
2. a template step linking a drill the package does not carry; the drill is revised between check and apply: `STALE_PLAN`, nothing written; re-check and apply writes the new head;
3. a drill revised in the same package is still written as its new head (unchanged behaviour);
4. a browser-style round trip: apply a `new:` template, re-check the rewritten files: unchanged, no `minted_id_exists`.
Negative control: the same cases 1, 2 and 4 against origin/main's source must fail. Also run: `route.test.ts`, `page.test.tsx`, the CI unit tests, typecheck, lint.

## Size
About 170 changed lines outside tests (F2 about 30, F3 about 50, F6 about 90). MIGRATIONS: NONE.

## PR b (after PR a merges; own draft PR, own plan, own GO)
27B-F1 to 27B-F4 (script renderings and total from blocks, the withdrawn-drill check on carried-forward steps, the withdrawn-drill message). Re-checked and planned then, at the origin/main of that day.

## Questions
None. Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched minted, plan hash, plan_hash, STALE_PLAN, drill version, re-check), this brief.
