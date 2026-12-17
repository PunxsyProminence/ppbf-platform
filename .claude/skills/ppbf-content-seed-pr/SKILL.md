---
name: ppbf-content-seed-pr
description: Use when moving reviewed content drafts for workout templates and their items, drills or tracks into apps/web/seed-data CSV files in a PR.
---

If this skill and a repository source disagree, the source wins.

1. Check on current main that every row being replaced still equals the row the draft started from. Stop and ask if any differ.
2. Apply changes by script, reading and writing bytes. Preserve LF and no BOM. First prove that main's files round-trip byte for byte through the writer.
3. Prove by script that the draft files match the content team's sha256 list, seed rows match drafts in drafted columns, all other rows and columns equal main, and no other file changed.
4. Put the script proof in the PR body.
5. Run npm run content:validate -- --dataset <name|all>. See apps/web/scripts/pilot-content-import.ts:26; apps/web/package.json:117.
6. Find the tests that read the changed files: git grep -l the changed CSV names in apps/web/src and apps/web/scripts test files. Run the non-pg ones; wait for CI for the *.pg.test.ts ones. Many pin per-lane counts or pages and need a narrow carve-out for new content (see apps/web/src/server/pilot/ft1ContentPackage.pg.test.ts:290-296).
7. State in the PR that changed templates become new versions with every child row re-minted and old versions kept; new templates start at v1. See apps/web/src/server/pilot/contentImport/datasets/templateScriptVersions.ts:23-28.
8. State that a template is held, with nothing written for it, when it holds a coach's in-app edit or a step links a held drill it would not fit. See apps/web/src/server/pilot/contentImport/datasets/templateScriptVersions.ts:31-34.
9. State that a child file replaces a parent's rows only if it contains at least one row for that parent. See apps/web/src/server/pilot/contentImport/datasets/templateScriptVersions.ts:39-44.
10. State that file child IDs are kept only for brand-new lineages. New versions always re-mint them. See apps/web/src/server/pilot/contentImport/datasets/templateScriptVersions.ts:456-458.
11. Check item IDs for a new lineage (a template the database does not hold yet, as when CI's apps/web/src/server/pilot/contentLabels.pg.test.ts:481-483 plans the committed templates): a file's item_id is kept, and a blank one becomes "wti_" plus the first 14 hex characters of sha256("<template_id>:<ordinal>"), the ordinal NFC-normalised and trimmed, and whole-number text such as '01' read as '1'. See apps/web/src/server/pilot/contentImport/datasets/templateScriptVersions.ts:67-75,456-458; apps/web/src/server/pilot/contentImport/ids.ts:146-148,159; apps/web/src/server/pilot/contentImport/datasets/templates.ts:50-51,66.
12. Simulate minting across the whole items file and require zero duplicates. A moved step's kept ID can collide with a minted ID and block the plan with duplicate_id. Prefer setting every item_id on a rewritten page to its minted page-and-step ID. See apps/web/src/server/pilot/contentImport/datasets/templateScriptVersions.ts:476-479 (an id planned twice is a duplicate_id) and apps/web/src/server/pilot/contentLabels.pg.test.ts:234 (the plan must have no blocking finding). npm run content:validate does not catch this clash: it skips blank ids (apps/web/src/server/pilot/contentImport/validate.ts:503-508).
13. Tie every line, safety, medical and legal lines included, to a ruling, the sizing file, a research file or the code; otherwise ask Overwatch. For minors, add no new warnings, gates or disclaimers. Invent no authority. See docs/current/CLOUD_LANE_RULES.md:30,34; docs/AI_CONTRIBUTOR_GUARDRAILS.md:33.
14. Add seed data only. Database loading belongs to App Overwatch, never the lane. See docs/current/CLOUD_LANE_RULES.md:6.
15. Follow ppbf-lane-pr for the PR itself.
