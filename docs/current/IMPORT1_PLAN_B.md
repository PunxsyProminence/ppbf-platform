# IMPORT-1 PR b plan: script imports never leave a stale rendering or total, or let a withdrawn drill through (27B-F1 to 27B-F4)

Lane IMPORT-1, PR b, after PR a (#2640) merged as e62325db. Read-only plan; nothing is built before
"OVERWATCH: GO". CI below means `apps/web/src/server/pilot/contentImport`. Line numbers are at
origin/main `f719317` (the brief's were at 84c806f5). Labels: OBSERVED = read in code.

## Findings re-checked at origin/main f719317

### 27B-F1 CONFIRMED (OBSERVED): a blocks-only import keeps a stored rendering made from blocks
- `CI/datasets/templateScriptVersions.ts:722-726`: a child file with no row for a script keeps the stored version's rows (`fromPackage ?? stored`), so a package with blocks and no renderings carries every stored rendering into the new version unchanged.
- `CI/datasets/sessionScripts.ts:60-65` (renderings child) and `CI/specs/sessionScripts.ts:155` (`generated_from_blocks`): a rendering says whether it was made from the blocks.
- The in-app edit re-renders those from the blocks it writes: `sessionScriptAuthoring.ts:243-259` `rerenderFromBlocks` (function at :244) (formats `BLOCK_RENDERED_FORMATS`, rows with `generated_from_blocks`), called at :830 and :887. The coach page shows where each rendering came from (`app/coach/session-scripts/page.tsx:956`), so a stale one reads as made from the current blocks.

### 27B-F2 CONFIRMED (OBSERVED): a blocks-only import keeps the stored total_minutes
- `CI/datasets/templateScriptVersions.ts:714-716`: with no root row in the package the root is the stored one, `total_minutes` included (`CI/specs/sessionScripts.ts:56`).
- The in-app edit recalculates when block minutes move: `sessionScriptAuthoring.ts:768-770`, `statedLength(stated, lastEnd)` (:126-130): the stated length stays, is never shorter than the blocks, and a length not stated stays not stated.

### 27B-F3 CONFIRMED (OBSERVED): steps carried forward from the stored version skip the withdrawn-drill check
- The withdrawn-drill check runs on package rows only: `CI/validate.ts:807-815`.
- Carried children (`templateScriptVersions.ts:725`) are written with the lineage's head drill at apply (:797-808, :869); a withdrawn head is still the head (`CI/lineage.ts:15`), so a template revised by its root row alone writes a new version whose carried step links a withdrawn drill.
- The held-drill check (`templateScriptVersions.ts` `misfitWithHeldDrill`) covers only drills held in the same plan.

### 27B-F4 CONFIRMED (OBSERVED): the withdrawn-drill message advises a step the planner never issues
- `CI/validate.ts:813-814`: "Write the step in words (free_text_drill), or restore the drill first."
- Issuing refuses a typed step: `workoutTemplates.ts:662-669` (`TYPED_STEP_REASON`, :474), :1027-1029. Ruled: OD-2026-11-19-030 ("B: Turn typed lines into library drills").

## Fix, per finding
All in the shared versioned engine and the script dataset config; nothing changes for drills or tracks.

- **27B-F1.** For a script unit that will be written (new / new_version) whose renderings are carried from the stored version (the package has no rendering row for it), every carried rendering with `generated_from_blocks` in `BLOCK_RENDERED_FORMATS` gets its body re-rendered from the blocks this version writes, with the version's name, by the in-app renderer (`renderingFromBlocks`). A hand-written rendering (`generated_from_blocks` false), or one in another format, is kept as stored. A package that sends renderings for the script is written as sent (unchanged).
- **27B-F2.** For a script unit that will be written whose root is carried from the stored version (no root row in the package), `total_minutes` = `statedLength(stored, last block end)`, the in-app rule: kept, never shorter than the blocks, not-stated stays not-stated. A root row in the package is written as the file says (unchanged).
- Order, for both: the outcome is decided on the package as given (so an unchanged script stays unchanged and writes nothing); only then, for a unit that will be written, are the derived total and renderings set and `fileSha256` re-taken on what will be written, so the plan hash (PR a) binds it. A re-import of the same files afterwards compares equal (the stored version now holds the derived values).
- **27B-F3.** For a unit that will be written, each step carried from the stored version that links a drill whose current version is withdrawn rejects the unit with a blocking `withdrawn_drill` finding, located at the root row (or the child file), naming the step, the drill and what to do, the same as a submitted step. Nothing is written for the plan (blocking, as today for a submitted step).
- **27B-F4.** The `withdrawn_drill` message (CI/validate.ts, and the new carried-step one) points the admin to a current library drill: "link a current drill from the gym's library in its place, or restore this drill first". No free_text_drill advice. Same code, still blocking, no new warning. Stored typed steps unchanged.
- Reuse without behaviour change: the importer core imports nothing outside its folder today, and `sessionScriptAuthoring.ts` imports `db.ts` and the importer's own `datasets/contentLabels.ts` (a cycle if the engine imported it). So (Question 2, A) `renderingFromBlocks` (with the private line helper it uses) and `statedLength` move verbatim into a new pure module `src/server/pilot/sessionScriptRendering.ts`, and `sessionScriptAuthoring.ts` imports them from there (its callers and output unchanged; its tests pin that).

## Allowlist (PR b)
CI `datasets/templateScriptVersions.ts`, `datasets/sessionScripts.ts`, `validate.ts` (the message), `specs/sessionScripts.ts` (read; no change expected), `lineage.ts` (read); `src/server/pilot/sessionScriptAuthoring.ts` (import the two helpers from the new module; no behaviour change); new `src/server/pilot/sessionScriptRendering.ts` (Question 2); tests: `src/server/pilot/contentImportTemplatesScripts.pg.test.ts`, any unit test pinning the message. Not touched: `workoutTemplates.ts` (TEMPLATE-1), the coach session-scripts page (RUNS-1), `upload.ts`, the admin page and route, any role, gate, migration or audit write. No open PR lists any of these files (checked every open PR's file list via the GitHub API on 2026-12-12).

## Named test
`cd apps/web && npm run test:migrations:content-import-templates-scripts`, new cases:
1. A script with a generated-from-blocks coach rendering and a hand-written one; a blocks-only import: the new version's generated rendering equals `renderingFromBlocks(name, new blocks)`, the hand-written one is kept word for word; the same files again are unchanged.
2. A blocks-only import whose last block ends after the stored total: the new version's total is raised to the blocks' end; a stored total not stated stays not stated; a root row in the package is written as the file says.
3. A template revised by its root row alone whose stored step links a drill withdrawn since: blocked `withdrawn_drill` naming the step; nothing written. The same for a script block.
4. The withdrawn-drill message points to a current library drill and no longer mentions free_text_drill.
Negative control: cases 1-4 against origin/main's source must fail. Also: `sessionScriptAuthoring` unit and pg suites (behaviour unchanged), every importer pg suite, typecheck, lint.

## Size
About 150 changed lines outside tests (F1 about 45, F2 about 15, F3 about 40, F4 about 5, the helper move about 45 counted as moved). MIGRATIONS: NONE.

## Questions (for App Overwatch, in the PR)
1. **27B-F4: a NEW typed (free_text) template step at check: refused, flagged, or neither?** The brief asks the plan to settle it.
   - **A (Recommended): neither; message change only.** OD-2026-11-15-001 makes a template of only typed steps a valid "Coach-run day: nothing to issue" that coaches run from the plan, so refusing a typed step would stop those loading; flagging it "cannot be issued" is a new warning, which this lane's rules exclude ("no new warnings"). Typed steps keep loading as today; OD-2026-11-19-030's conversion work turns them into library drills separately.
   - B: refused at check (blocking) when a template mixes typed steps with drills. Narrower than refusing all, but a new gate on content the Backbone kept on purpose (D-OQ44), and it would block the 11 mixed templates' re-import until that conversion lands.
   - C: flagged at check as "cannot be issued" (a non-blocking line). A new warning: needs a ruling against "no new warnings".
2. **New pure module for the two reused helpers?** A (Recommended): yes, `src/server/pilot/sessionScriptRendering.ts`, moved verbatim, `sessionScriptAuthoring.ts` imports from it. B: the engine imports `sessionScriptAuthoring.ts` directly (an import cycle through `datasets/contentLabels.ts`, and the database module loaded into the import core).

Checked, not answered in: docs/current/OWNER_DECISIONS.md (OD-2026-11-19-030, OD-2026-11-15-001; searched free_text_drill, typed step, cannot be issued, rendering, total_minutes), docs/content-review/w4-sizing/W4_SIZING.md (no IMPORT-1 section on main), this lane's brief, PR a's OVERWATCH comments.
