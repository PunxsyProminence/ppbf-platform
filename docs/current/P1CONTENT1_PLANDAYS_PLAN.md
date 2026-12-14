# P1CONTENT-1 PR b: plan days for the five rewritten Phase 1 workouts (plan)

Lane P1CONTENT-1, wave 5 brief (App build lane, 2026-12-14). Rulings: OD-2026-12-11-004, OD-2026-12-14-001; Jason 2026-12-14 "Sparring is Fri,", "Yes, as shown", "Yes, use it" (OWNER_DECISIONS entry owed by App Overwatch; cited from the brief). The odd and even weeks are the workouts session's detail, not the owner's words.

Read at origin/main `fb41267`. Labels: OBSERVED (read in code or data, with file:line), INFERRED.

## 1. What is wrong today (OBSERVED)

- `apps/web/seed-data/training-tracks/seed_track_block_sessions.csv:133-587`: track `trk_eaa2ecb5091bff` has 455 plan days, one row per day (block 2 = Scenario B, 26 weeks, 182 rows; block 3 = Scenario C, 39 weeks, 273 rows, ordinals 1-273). Every day except Scenario B Friday points at a one-line workout whose steps are typed lines.
- Scenario C still follows the old week: Wednesday evening sparring (`wtp_c4ce7036fc104d` step 2, controlled_sparring), Thursday evening constrained live (`wtp_43010f10a6b0b3` step 2, controlled_sparring), Friday upper strength + pads (`wtp_4d5eb0ed94d617`), Saturday sprints in the morning (`wtp_d359ba85193b3b` step 2). The new week (brief table) moves sparring to Friday evening, one-way live to Wednesday evening, upper strength + pads to Thursday, restoration to Saturday morning and the sprints to Monday morning.

## 2. The change (seed rows only; no app code, no migration)

Files: `seed-data/training-tracks/seed_track_block_sessions.csv`; `seed-data/workout-templates/seed_workout_templates.csv` and `seed_workout_template_items.csv` (the five one-line Scenario C workouts below only). Built after PR a (#2748) merges, from a fresh origin/main: PR a edits the same two template files.

**Scenario B (block 2), only days whose whole day is written:**
- Monday weeks 1-26 (26 rows): `wtp_6bdab8e5169726` -> `wtp_c2c4bec001a56b` (Boxing skill 90).
- Saturday weeks 9-16 and 18, 20, 22, 24, 26 (13 rows): `wtp_000d2b85b29bbb` -> `wtp_6de6cb7607bb2b` (intervals 45). Weeks 1-8 and 17-25 odd stay on the one-line Saturday (the easy run, no page).
- Friday already points at `wtp_f76a229c0ca26a`. Tuesday, Wednesday, Thursday, Sunday: no change (Tuesday's other half is not written).

**Scenario C (block 3), Wednesday to Saturday in this one PR:**

| Day | Morning row | Evening row |
|---|---|---|
| Monday | weeks 1-4 and odd weeks: `wtp_6de6cb7607bb2b`; even weeks from 6: `wtp_e3aa9cda9f1675` (becomes the sprint morning) | every week `wtp_c2c4bec001a56b` |
| Tuesday | one row, no change (`wtp_6664906527b540`) | |
| Wednesday | `wtp_c4ce7036fc104d`, cut to its mobility + neck step | `wtp_f76a229c0ca26a` |
| Thursday | one row, `wtp_43010f10a6b0b3`, which becomes the one-line Friday's two steps (upper strength AM, pads and footwork PM) | |
| Friday | one row, `wtp_040289603033b6` (sparring) | |
| Saturday | one row, `wtp_d359ba85193b3b`: the restoration step (from the one-line Thursday), then its own bag intervals step | |
| Sunday | one row, no change | |

Block 3 goes from 7 to 9 rows a week (273 -> 351). The morning row has the lower ordinal, so every reader that orders by ordinal shows morning first. Ordinals renumbered 1-351 in week, day, morning-then-evening order; `block_session_id` stays blank (the importer mints it per track version, `contentImport/datasets/trainingTracks.ts:45`).

**The one-line workouts (same lineage, new version at load):**
- `wtp_e3aa9cda9f1675` Monday: its two steps leave; it holds the sprint step from `wtp_d359ba85193b3b` item 2. Intent `Conditioning 40 min: SIT 4 × 30 s`, 40 min, session_type `conditioning`.
- `wtp_c4ce7036fc104d` Wednesday: its sparring step leaves; it keeps `Mobility + neck 25 min`. Intent `Mobility + neck 25 min`, 25 min, session_type `warmup` (QUESTION 1).
- `wtp_43010f10a6b0b3` Thursday: its restoration and live steps leave; it holds `wtp_4d5eb0ed94d617` items 1 and 2. Intent `Strength 70 min: upper explosive + plyos | Boxing skill 75 min: pads, footwork`, 75 min, `technical` (as the one-line Friday is today).
- `wtp_d359ba85193b3b` Saturday: item 1 the restoration step from `wtp_43010f10a6b0b3` item 1, item 2 its own bag intervals step; the sprint step leaves. Intent `Restoration 40 min: low-load movement and aerobic restoration work | Boxing + conditioning 90 min: bag intervals, distance games`, 90 min, `technical`.
- A moved step keeps its words, its block, contact level and every `details` key. `moved_from` is set to where it stands today and its earlier `moved_from` is kept after it ("..., earlier <old value>"); `changed_by` gets "; Jason 2026-12-14 (Scenario C week, \"Yes, as shown\")" appended, the way `wtp_d359ba85193b3b` item 2 records its last move (seed_workout_template_items.csv, OBSERVED).
- Template `details`: a `conditioning_categories` entry goes with its step (its `for_item_id` set to the step's id in the new file; no code reads `for_item_id`: grep over `src/server/pilot` and `scripts`, OBSERVED). `contact_structure`: Wednesday and Thursday become `non_contact` (no step above none left). `day_role`: Thursday takes the one-line Friday's `reinforcement`; Wednesday's `live or sparring anchor` no longer fits (QUESTION 1).
- `field_labels` of each changed field: a label with the brief and this PR as source, status INFERRED. Nothing else changes; Tuesday, Sunday and the Scenario B one-liners are untouched.

## 3. Taking the old one-line Friday out of use (`wtp_4d5eb0ed94d617`)

These files cannot withdraw it. `active` is a system column ("withdrawing a template is a separate action", `contentImport/specs/templates.ts:91`), a revision keeps the old head's flag (`datasets/templates.ts:27-31`), and no withdraw action for workout templates was found in `src/server` or `app/api` (grep; only supersession writes `active = false`, `workoutTemplateEdit.ts:400`). The coach's template list shows every active template whether or not a plan day uses it (`listWorkoutTemplates`, `workoutTemplates.ts:162-176`). After this PR no plan day names it; a coach can still pick it from the library by name. Its content (strength + pads, no live step) is the same as the new Thursday. QUESTION 2.

## 4. Readers of two rows on one day (OBSERVED unless marked)

| Reader | Keys on | With two rows on a day | Morning vs evening |
|---|---|---|---|
| Class plans (`classPlans.ts:132-137`, `classPlanShapes.ts:61-75`, `app/coach/class-plans/page.tsx:67,188,229`) | block_session_id, ordered by ordinal | both cards show, both labelled "Monday", keyed by block_session_id (no clash); the plan list's "N days" counts rows (`classPlans.ts:36-37`), so it reads 78 more than the days | ordinal order only; told apart by workout name |
| Athlete plan progress (`athletePlanProgress.ts:224-233,240,264,295`; `PlanProgress.tsx` ~115, 433, 468) | block_session_id | both rows show "Week n, Monday: <workout>", each with its own mark; "next session" walks morning then evening | ordinal order and workout name |
| Marks (`athleteTrackProgress.ts:134-141,156-166`; progress table PK and FK, `infra/azure/pilot_slice_postgres_athlete_track_session_progress_migration.sql:83-92`) | (block, block_session_id) | two independent marks; nothing collides | n/a |
| Issuing from a plan day (`PlanProgress.tsx:306-327`; `workoutTemplates.ts:890-910`) | request key per (athlete, block_session_id) | each row issues on its own | n/a |
| Athletes on plan (`athletesOnPlan.ts:36-50`) | blocks and marks only | no change | n/a |
| Start on a plan (`athleteTrackStart.ts:260-281`), advance (`athletePlanAdvance.ts`) | track_blocks only | no change | n/a |
| Print | none found for plans (grep) | | |

Table and importer: no column for a slot (`infra/azure/pilot_slice_postgres_training_tracks_migration.sql:143-162`); unique only on (track, block_order, ordinal) (:156); the file key is (track_id, block_order, ordinal) (`specs/trainingTracks.ts:310`); nothing refuses two rows on one (week, day). So nothing breaks, nothing needs code to work. What reads wrong: two "Monday" labels with no "morning"/"evening", and "N days" on the plan list. A label needs a `slot` column: a migration plus about 40-80 lines in 5-6 files (importer spec, exporter, the two readers and their pages, the count) (INFERRED). Not in this PR: QUESTION 3.

What each changed read takes off the screen and makes the server do: no read is added or repeated. The same queries return more rows (block 3: 78 more); a failed read behaves as today.

## 5. A load makes a new plan version; started athletes keep theirs (OBSERVED)

A changed session makes a new track version; the old head is superseded and inactive, its blocks and sessions kept; the new version re-mints every id (`datasets/trainingTracks.ts:15-20,45,68-76`). A started athlete is pinned by `athlete_development_blocks.source_track_block_id` (old version's block), and progress reads that block's own track's sessions (`athletePlanProgress.ts:164-175,230`); marks point at old `block_session_id`s, which the FK keeps (`...progress_migration.sql:37-40`). Existing tests cover this only by direct SQL (`athletePlanProgress.pg.test.ts:519`) or with no athlete (`trainingTracks.pg.test.ts:458`).

## 6. Tests

1. **New unit test** `src/server/pilot/phase1ScenarioCWeek.test.ts` (reads the committed CSVs): for track `trk_eaa2ecb5091bff` block 3, every week 1-39, the day's rows' workouts' steps: a day is live if any step is above `light_technical`. Asserts no live step on two days running (Sunday to next Monday included), none on Thursday, live on exactly Wednesday and Friday; two rows on Monday and Wednesday and one on the other days; morning row first; Monday morning by the odd/even rule; Scenario B Monday and the listed Saturdays point at the new pages. **Shown failing on main first:** main has live Wednesday then live Thursday (`wtp_c4ce7036fc104d` step 2, `wtp_43010f10a6b0b3` step 2).
2. **New pg case** in `athletePlanProgress.pg.test.ts`: load the committed package through `runApply`, start an athlete on the plan and mark two sessions, then load a package whose block 3 sessions differ (a new track version), and assert the athlete's progress read shows the same days (block_session_ids, weeks, days, workouts) and the same marks as before the load, while a new start gets the new version. Negative control: the same case with the old version's sessions deleted in the test (mutation) fails. (Passes on main too: it proves existing behaviour the brief asks to see.)
3. Suites that pin these rows, updated as PR a did (expected: `classPlans.pg.test.ts`, `backbone-export-*`, `committedTemplateIssueSweep.test.ts`, `trainingTracks` counts); `content:validate` for both datasets; the importer plan on a real Postgres (main's files loaded, then this branch's): workout-templates 4 new versions, training-tracks 1 new version, 0 rejected.

## 7. Size and collisions

About 450 changed CSV lines (block 3's 273 rows renumber, +78 rows, 39 Scenario B rows, 4 template rows, about 8 item rows) plus about 150 lines of tests. Over the 400-line guide, but seed rows, as #2651 and PR a. Open PRs checked before push: none touches these files except PR a (#2748), hence built after it merges.
