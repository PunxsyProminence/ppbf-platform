# P1CONTENT-1 PR b: Phase 1 plan days from the day map (plan)

Lane P1CONTENT-1, wave 5 brief (App build lane, 2026-12-14). Rewritten to App Overwatch's comments on #2749 of 2026-12-14 03:11Z (HOLD, what changes) and 03:31Z (the day map is final; rewrite when PR d is up; no building before that). Rulings: OD-2026-12-11-004, OD-2026-12-14-001.

Labels: OBSERVED (read in code or data, with file:line, or computed from the named files), INFERRED. Nothing here is built yet.

## 1. Input

- **The map:** branch `overwatch/phase1-content-drafts` at `05d6d830d78d0753fc76fa0a1b9845425d4d2547`, `docs/content-review/phase1-drafts/phase1-plan-days-MAP-DRAFT.csv`. Its sha256 was checked here and matches `f3786ccf0efde0363a44afbbff1605959a6649567629f5e92dd0594e4bc2208b`. It has 702 rows and these columns: `track_id, block_order, scenario, week, day, slot, template_id, page_name, minutes, topic, lighter_week, page_in_plan_today`.
- **The pages it opens:** 29, all of them in the seed once PR a (#2748), PR d (#2758) and PR d part 2 (#2762) merge. The 15 `NEW-` names map to the ids in `docs/content-review/phase1/PHASE1_PAGES_D_IDS.md`. Every page name and minute count in the map equals the page's row (script over the map and #2762's head `a46341d` plus PR a's rows: 0 mismatches, OBSERVED).
- **What is in the plan today:** `apps/web/seed-data/training-tracks/seed_track_block_sessions.csv`, track `trk_eaa2ecb5091bff`. Block 2 (Scenario B) has 182 rows and block 3 (Scenario C) 273: one row a day, `day` the plain weekday. The map's `page_in_plan_today` equals today's row on all 702 map rows (OBSERVED).

## 2. The change: seed rows and one word of app text; no migration

1. **Rows.** Blocks 2 and 3 of `trk_eaa2ecb5091bff` are replaced by the map's rows: block 2 goes from 182 to 234 rows, block 3 from 273 to 468.
   - `template_lineage_id` comes from the map's `template_id`, with each `NEW-` name swapped for its minted id.
   - `week` is the map's week.
   - Ordinals run 1..n per block in week, weekday, morning-then-evening order, so every reader that orders by ordinal shows morning first.
   - `block_session_id` stays blank (the importer mints it per track version, `contentImport/datasets/trainingTracks.ts:45`).
   - Block 1 (which has no session rows, on main or here) and every other track are untouched: checked by script, every other line of the sessions file and the blocks file are the same bytes as main.
   - The tracks file is main's except one cell (App Overwatch on #2749, 08:29Z): in `trk_eaa2ecb5091bff`'s `details`, `owner_passages[9].difference[0]` no longer describes the old Scenario C week. `reading` now starts "The source plan put sprint intervals on Thursday morning…", and `label` ends "; Scenario C's days were set again by Jason 2026-12-14, OD-2026-12-14-004". A field-by-field compare against main finds only those two strings.
   - `topic`, `lighter_week` and `page_name` have no column in the table (`infra/azure/pilot_slice_postgres_training_tracks_migration.sql:143-162`) and are not carried.
2. **`day` text (03:11Z item 2):**
   - On a day with two rows: `Monday morning` (slot AM) and `Monday evening` (slot PM).
   - On a day with one row: the plain weekday, whichever slot it is.
   - `day` is free text: `specs/trainingTracks.ts:319` reads "The day, exactly as the backbone writes it"; the column has no check beyond not blank (`training_tracks_migration.sql:150,160`).
   - Readers only print it: `classPlanShapes.ts:72` into `class-plans/page.tsx:67`, and `athletePlanProgress.ts:225,269,303` into `PlanProgress.tsx:115,434`.
   - A grep of `src` for code that compares `day` to a weekday found none (OBSERVED; `gymTime.ts:223-227` makes a weekday from a date for other screens and reads no plan rows).
3. **Plan list:** `app/coach/class-plans/page.tsx:188` changes `${track.day_count} days` to `${track.day_count} sessions`. `day_count` counts rows (`classPlans.ts:36-37`), so "sessions" is true for every plan. The field name stays. `class-plans/page.test.tsx` does not pin the word (grep "days": only the `days:` field, line 37).
4. **Pages no day opens any more (03:11Z item 4: leave them, list them):**
   - `wtp_6bdab8e5169726`
   - `wtp_e3aa9cda9f1675`
   - `wtp_b604cd74564a8c`
   - `wtp_4d5eb0ed94d617`

   These are exactly the pages in `page_in_plan_today` that the map's `template_id` never names (OBSERVED). They stay active in the library. A coach can still open them by name; no file here can withdraw a template (`contentImport/specs/templates.ts:91`).
5. **Weakest-topic weeks** (Scenario B weeks 25-26, Scenario C weeks 37-39) open `wtp_c2c4bec001a56b`, the general boxing skill page, on purpose (03:31Z). They are not changed to the angles page.

Both scenarios change in this one PR (03:31Z): the workouts session warns that changing Scenario C Wednesday to Saturday piecemeal shows live work three days running.

## 3. What the map gives, computed (OBSERVED)

Live means a step at `controlled_sparring` or `open_sparring`, taken from the pages' steps on #2762 plus PR a's rows. Days run Monday to Sunday, and Sunday to the next Monday counts as "running".

| | Scenario B (block 2) | Scenario C (block 3) |
|---|---|---|
| Weeks | 26, every week all seven days | 39, every week all seven days |
| Rows | 234 | 468 |
| Days with morning and evening | 52 | 195 |
| Days with one row | 130 (78 evening, 52 morning) | 78 (39 evening, 39 morning) |
| Live days | Friday, every week (`wtp_f76a229c0ca26a`) | Wednesday (`wtp_c4ce7036fc104d`) and Friday (`wtp_040289603033b6`), every week |
| Live two days running | none | none |

Distinct pages opened: 29. Unresolved `NEW-` names: none.

## 4. Readers of two rows on one day (from the earlier plan, still OBSERVED at main)

- Class plans and athlete plan progress key on `block_session_id` and order by ordinal. Both rows show, morning first, now labelled "morning"/"evening".
- Each row gets its own mark (the progress table's key is per block session) and issues on its own.
- Plan start and advance read blocks only.
- The table is unique only on (track, block_order, ordinal), so nothing refuses two rows on one weekday.
- No read is added or repeated; the same queries return more rows (blocks 2 and 3: 247 more).

## 5. A load makes a new plan version; started athletes keep theirs

- A changed session makes a new track version. The old head is superseded with its blocks and sessions kept, and the new version re-mints every id (`datasets/trainingTracks.ts:15-20,45,68-76`).
- A started athlete is pinned to the old version's block, and their progress reads that block's sessions (`athletePlanProgress.ts:164-175,230`). Their marks keep their foreign keys.

## 6. Tests

1. **New unit test** `src/server/pilot/phase1PlanDays.test.ts`, reading the committed CSVs through the importer's parser. For both blocks of `trk_eaa2ecb5091bff` it checks:
   - every week has all seven days, each with one or two rows;
   - a two-row day is `<Day> morning` then `<Day> evening`, with the morning ordinal lower; a one-row day is the plain weekday;
   - ordinals are 1..n with no gap;
   - every row names a page in the seed, and no `NEW-` text appears anywhere in seed-data;
   - live days come from the rows: Friday only in Scenario B, Wednesday and Friday in Scenario C, and never two days running in either (Sunday to Monday included);
   - the four pages above are opened by no day;
   - the weakest-topic weeks open `wtp_c2c4bec001a56b`.

   **Shown failing on main first:** with main's rows, 4 of its 9 cases fail (both seven-day cases, Scenario C's live days, and the unopened pages / weakest weeks); Scenario B's live-day case passes on main, as Friday is already its only live day. Main has one row a day, and Scenario C has live Wednesday then live Thursday (`wtp_c4ce7036fc104d` step 2, `wtp_43010f10a6b0b3` step 2, both controlled_sparring typed lines).
2. **New pg case** in `athletePlanProgress.pg.test.ts` (as built):
   - load a small fixture package (one track, one block, two sessions, with its stage and templates) through the importer's own `planImport` and `applyImport`;
   - put an athlete on that version's block and mark one session (rows written as the suite's other cases write them, not through the start and mark routes);
   - load the same package with the day map's shape (a morning and an evening row on one day): a new track version;
   - assert the athlete's progress read is exactly what it was before the load, and that a block taken from the new version reads the new rows.

   Negative control: deleting the old version's sessions (a mutation) fails it. It does not call the real start path (`athleteTrackStart.ts` picks the current active version; `startableTracks.ts` admits only listed lineages, so a fixture track cannot be started there). This case passes on main too: it proves existing behaviour the brief asks to see.
3. **Suites that pin these rows, updated:**
   - `backbone-export-amateur-pro.test.ts` and `apContentPackage.pg.test.ts` pin 498 block sessions for lane AP's tracks; that becomes 745 (498 - 455 + 702, INFERRED until run).
   - `classPlans.pg.test.ts` counts sessions from the file.
   - `class-plans/page.test.tsx`: one assertion added that the list reads "sessions".
   - Also: `content:validate` for training-tracks and workout-templates, and the importer plan on a real Postgres (main's files loaded, then this branch's): training-tracks 1 new version, 0 rejected.
4. **Note:** `scripts/backbone-export-amateur-pro.mjs` regenerates this track from the Backbone (`BLOCKS_BY_TRACK`). A re-run refuses over these rows and names them; `--allow-overwrite` would put the Backbone's rows back. One comment line says so in the script. Its frozen-Backbone case (`backbone-export-amateur-pro.test.ts`, skipped where the owner's frozen folder is absent, as in CI) expects an exact refusal naming only lane W4-8's rows and a byte-for-byte regeneration, so it will not hold over this lane's rows as written.

## 7. Order, size and collisions

- Built on a branch that holds #2748, #2753, #2758 and #2762 (App Overwatch's GO on #2749, 04:17Z); a later head of any of them is merged in before READY. It merges last, after the production load: every row names a template lineage, which "at plan ... must have a current, active version in the organization" (`contentImport/specs/trainingTracks.ts:323`), so the 15 new pages must be loaded first.
- About 700 changed CSV lines (blocks 2 and 3 rewritten), one line of app text, and about 200 lines of tests. That is over the 400-line guide, but it is seed rows, and 03:31Z asks for both scenarios in one PR.
- No open PR touches `seed_track_block_sessions.csv` or `class-plans/page.tsx` (checked against all 29 open PRs, 2026-12-14; re-checked before the first push).
