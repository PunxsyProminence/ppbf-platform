# IMPORTVIEW-1 plan (read-only; no code in this PR)

Re-checked at origin/main cc8384a (brief cites 84c806f5; no file in the lane allowlist changed between them: `git diff --stat 84c806f5 origin/main` over those paths is empty). CI = apps/web/src/server/pilot/contentImport.

## Findings at origin/main (OBSERVED)
| Finding | Still there? | Evidence |
|---|---|---|
| 27A-F1 preview shows no field/step changes | Yes | `PlanUnitView` (CI/upload.ts:272-286) has name, versions, reasons only; `planView` (:335-348) maps nothing else; page.tsx:175-183 renders those only |
| 27A-F5 no "what this import changed" screen | Yes, with a wrinkle | Ledger rows hold content + import_id (CI/ledger.ts:84-99) but only registries, catalogSnapshot write them (`appendLedgerRow` in datasets/registries.ts:272, catalogSnapshot.ts:223). **Drills write no ledger rows** (drills.ts:592 `ledgerRows: 0`); their versions live in `drill_library`. audit row holds ids and counts only (apply.ts:141-147); app/audit/page.tsx shows no import detail |
| 27A-F4 Audit Trace 50 newest, no paging/filter | Yes | page.tsx:54 `limit: 50`; route has `entity_type`/`entity_id` filters (route.ts:104-105) and `limit` max 100 (:130) but **no cursor**, so "show older" needs a `before` param |
| 27A-F7 held-only package says "Nothing to apply" | Yes | page.tsx:594; `changes = new + new_version` (plan.ts:218) so held items count 0; drills.ts:497-498 sets `held`. Same words in cli.ts:448 (CLI; not in allowlist, left alone) |
| 27A-F8 prompt not refetched after import | Yes | page.tsx:294-301 `if (prompt.kind === 'ready')` reuses text for the whole visit; route GET reads live drills (content-import route.ts:145) |
| 27A-F9 counts mix kinds; revised drill counted twice | Yes | drills.ts:611 pushes the superseded head to `updated`, :640 pushes the new version to `inserted`; contentLabels.ts:189/206/219 push label and stage-link rows into the same lists; page.tsx:609 prints `inserted` as "added", `updated` as "revised" |

None dropped.

## Split (order; each its own draft PR with its own plan and GO)
1. **PR a (~150 lines): F7, F8, F9** - page.tsx (nothing-to-apply, prompt, counts hunks); drills.ts and contentLabels.ts counts only.
   - F7: when `changes === 0` and units include `held`, say "Nothing to apply: N item(s) are held because a coach edited them in the app (or a held dependency); nothing else changed." Otherwise old text.
   - F8: after an apply with `importId`, reset `prompt` to idle so the next press refetches; first-press-copies-cached rule kept otherwise.
   - F9: counts per kind (drills added / drills revised / label sets / stage links / history rows); a revised drill counted once (new version of an existing lineage = revised, not also added).
2. **PR b (~150): F4** - audit page "Show older" (cursor = oldest `created_at` shown) plus an entity-type/entity-id filter; route gains optional `before` (ISO timestamp) bound into the existing query. Roles, `COACH_ALLOWED_ENTITY_TYPES` gate and the athlete scoping untouched.
3. **PR c (~300): F1** - `PlanUnitView` gains `changes: {field, before, after}[]` and step changes; datasets: **drills and templates first** (say so in the page). Others show "changed (details not shown)" as today.
4. **PR d (~350): F5** - read-only route (admin only, same `requireRole` as the importer: organization_admin, admin) returning one import's changes + a "What this import changed" panel. Registered in apiRouteInventory.json.

## File allowlist per PR
a: page.tsx, datasets/drills.ts, datasets/contentLabels.ts, tests. b: app/audit/page.tsx, app/api/pilot/audit/get/route.ts, tests. c: CI/upload.ts, page.tsx (preview hunk), tests (+ plan.ts read only). d: CI/ledger.ts (a read), new route, apiRouteInventory.json, page.tsx, tests.

## Named test and negative control
Per PR a named vitest file, run before and after; negative control = the same cases run against origin/main's source and failing: a `contentImportView.test.ts` per PR (held-only message; prompt refetch; per-kind counts and one count for a revised drill; audit `before` paging; preview diff; changes route role gate).

## Rules unchanged
Who may import (organization_admin, admin) and who may read audit (organization_admin, coach) unchanged; no new role, warning, gate, consent rule or audit row; no AI.

## QUESTIONS FOR App Overwatch (recommended first)
Checked, not answered in: OWNER_DECISIONS.md (no ruling on import preview/changes view), CLOUD_LANE_RULES.md, this brief.
1. **F9 kinds.** `DatasetWriteResult` (datasets/index.ts, not on the allowlist) has only `inserted`/`updated`. Options: (A, recommended) add one optional field `counts?: Record<string, number>` there (type only; engines fill it; audit row unchanged); (B) page infers kind from id prefix (drl_ vs "labels"/"stage link" strings), no index.ts edit but brittle.
2. **F1/F5 for drills.** The preview needs the drill's database content and F5 needs the previous version; neither is in the allowlist. Options: (A, recommended) allow a read-only export of drills.ts `databaseUnit` / a before-content lookup in drill_library by lineage for the changes route (read only); (B) show drill detail only from the file side (after, not before), which fails the finding.
3. **F5 source.** Because drills write no ledger rows, for drills the view reads `drill_library` versions named by the audit row's inserted/updated ids; registries/catalog read the ledger by import_id. OK, or should drills start writing ledger rows (an engine change, held by IMPORT-1)?
