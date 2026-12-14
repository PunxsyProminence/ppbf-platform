# NOTSET plan: workout templates may leave length and difficulty "not set"

Lane NOTSET, step 1 (plan only). **GO: App Overwatch on PR #2437, 2026-12-04 (comment 7420826188), for PR-1, PR-2 and PR-3 as in section 8; Q1 A, Q2 A; two adversarial reviewers on PR-1, one each on PR-2 and PR-3.**
Every fact below was read on main `c99ea1bf25db9c1f66f7b518bd76a886ffd79d46` (2026-12-04) unless it says otherwise.
Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED, QUESTION.

## 1. The ruling and what it changes

- **Jason, 2026-12-04** (App Overwatch chat, verbatim as relayed in this lane's brief): *"let get this in Workout templates showing "not set" for length and difficulty."*
  A records PR is to follow; a search of `docs/current/OWNER_DECISIONS.md` on this main found no 2026-12-04 entry for it (the two 2026-12-04 entries, OD-2026-12-04-001 and -002, are about other subjects).
- It changes **OD-2026-11-17-001 ruling 3** ("The four fields stay required in the import and the database") for two fields only: `difficulty` and `duration_minutes` on `pilot.workout_templates`. `session_type` and `intent` stay required. Rulings 1 and 2 (the drafted values and their labels) are not touched.
- It is design-fix item **P8**: `docs/current/ACTIVE_WORK.md` line 179 (lane DFX-b, "NOT BUILT: P8 (Workout templates: length and difficulty are NOT NULL, OD-2026-11-17-001, so "not set" cannot render)"); `OWNER_DECISIONS.md` line 1137 ("P8 "not set" dropped (OD-2026-11-17-001)").
- **App Overwatch's reading, built as written** (its words, not Jason's): values already loaded stay exactly as they are, with no backfill and no data change; from now on either field may be empty (the database stores null, the import loads a blank as null and no longer refuses or drafts it, a coach editing a template may leave either "not set"); every screen that shows a template's length or difficulty shows the words "not set" when it is null; anything that adds up or compares template minutes handles null without inventing a number; no new warning, gate, banner or disclaimer.

## 2. Facts re-checked

| Fact | Where (OBSERVED) |
|---|---|
| `difficulty text not null default 'intermediate'` | `infra/azure/pilot_slice_postgres_workout_templates_v2_migration.sql:52` |
| `duration_minutes integer not null`, inline check named `workout_templates_duration_minutes_check` | same file `:54` (was 15-180) |
| Duration check is now 1 to 180, same name, replaced only while it still reads `>= 15` | `infra/azure/pilot_slice_postgres_workout_template_details_migration.sql:69-83` |
| Difficulty check `pilot_workout_templates_difficulty_check`, `difficulty in ('beginner','intermediate','advanced','elite')`, added only when missing | v2 migration `:103-109` |
| Library index on `(organization_id, session_type, difficulty) where active` | v2 migration `:137-138` (a null is indexed like any value; no change needed) |
| The import's vocabulary and bound lists name both checks by name, and a pg test compares them with the live definitions | `apps/web/src/server/pilot/contentImport/vocabularies.ts:62-68`, `:294-299`; `contentImportVocabularies.pg.test.ts:145-188` |
| The server type already says `difficulty: ... \| null`, `duration_minutes: number \| null` | `apps/web/src/server/pilot/workoutTemplates.ts:80`, `:82` |
| The coach page already handles a null defensively, but shows nothing or "Not written yet", never "not set" | `apps/web/app/coach/workout-templates/page.tsx:715-725`, `:794`, `:796`, `:1365` |
| No template row on main has either field blank | the one committed package file `apps/web/seed-data/workout-templates/seed_workout_templates.csv`: 144 rows, 0 blank `difficulty`, 0 blank `duration_minutes` (Python `csv` read of the file at this SHA). The golden-test input file has 12 rows, 0 blank. |
| No in-app CREATE path for a template exists | `apps/web/app/api/pilot/workout-templates/route.ts` exports `GET` (`:75`) and `PATCH` (`:133`) only; the only SQL insert sites are `workoutTemplateEdit.ts:400` (a new version) and the content-import engine. A template is created only by the content import, so "creating a template" is covered by the import change (section 4). This plan adds no create route. |

**A Postgres CHECK already passes a NULL** (the expression is unknown, not false). UNVERIFIED from this container: `www.postgresql.org` is refused by this environment's network (curl and WebFetch both failed, 2026-12-04). The migration does not rely on it: it writes the checks in the explicit `x is null or ...` form, which is this repo's form for every nullable checked column (v2 migration `:79`; `pilot_slice_postgres_session_scripts_migration.sql:38`), and PR-1's pg test proves a NULL is stored and a bad value is still refused against a real Postgres.

## 3. The migration (PR-1)

New slug **`workout-template-not-set`**. Files, as the newest migration PR (#2400, merged `e4f8872b`, 2026-12-04) touched them:

- `infra/azure/pilot_slice_postgres_workout_template_not_set_migration.sql` (new)
- `apps/web/scripts/pilot-apply-workout-template-not-set-migration.mjs` (new runner)
- `apps/web/package.json`: `pilot:apply-workout-template-not-set` and `test:migrations:workout-template-not-set` (one line each; registration file)
- `.github/workflows/apply-migrations.yml`: the dispatch choice (`:291` neighbourhood), the `all` loop (`:479`) and the coverage `case` list (`:491`), the new slug appended last on each (registration file)

**SQL, in order, no `begin;`/`commit;` (the runner opens the transaction):**

1. Guard: raise `WORKOUT_TEMPLATE_NOT_SET_NOT_READY` unless `pilot.workout_templates` exists and has the `details` column (the mark that `workout-template-details` has run; it must run first, because it is the migration that sets the 1-180 duration check this one rewrites).
2. `alter table pilot.workout_templates alter column difficulty drop not null;`
3. `alter table pilot.workout_templates alter column difficulty drop default;` (no default: a template that says nothing has no difficulty, not "intermediate")
4. `alter table pilot.workout_templates alter column duration_minutes drop not null;`
5. In one `do $$` block, each check replaced only while its definition does not yet contain `IS NULL`, then added only when missing, under the **same names** (the import's mirror lists and their pg test look them up by name):
   - `pilot_workout_templates_difficulty_check`: `check (difficulty is null or difficulty in ('beginner','intermediate','advanced','elite'))`
   - `workout_templates_duration_minutes_check`: `check (duration_minutes is null or duration_minutes between 1 and 180)`
6. `comment on column` for both columns: null means "not set" (Jason 2026-12-04).

**Re-runnable.** `drop not null` on a nullable column and `drop default` with no default are no-ops; the checks are rewritten only while they lack `IS NULL`. Re-running the older migrations afterwards is also a no-op (INFERRED from their text): v2 adds its difficulty check only when the name is missing (`:104-109`), and the details migration drops the duration check only while it reads `>= 15` (`:72-77`).

**No data change.** No `update`, no backfill, no delete. Every row that passed the old checks passes the new ones; the values drafted under OD-2026-11-17-001 rulings 1 and 2 stay as stored, and so do their labels.

**Runner** (copy of `pilot-apply-medical-restriction-request-key-migration.mjs`): `BEGIN`, then `set local lock_timeout = '10s'` right after it, then the SQL, then a readiness query, then `COMMIT`; any failure rolls back. Readiness asserts the result, each piece looked up on `pilot.workout_templates`: `difficulty` is not `attnotnull` and has no default (`atthasdef` false); `duration_minutes` is not `attnotnull`; both checks exist, are validated, and equal IN FULL the text Postgres stores for this migration's own checks (the exact strings are read from a real Postgres in the pg test, not guessed here). Lock (INFERRED from Postgres's ALTER TABLE behaviour, docs not reachable from here): a brief exclusive lock on `pilot.workout_templates` and a scan of its rows (about 144 on main's package) to validate the two checks; the 10-second lock timeout gives up rather than queue the coach page's reads behind a long transaction.

**Release order.** Safe either way round (INFERRED from the code paths above): with the migration applied and old code deployed, nothing writes a null, and the old page and types already accept one. With new code (PR-2, PR-3) deployed before the migration is applied, a "not set" save or a blank import row fails at the database and nothing is written (a NOT NULL or check violation inside the import's or edit's transaction). A release applies migrations before the deploy, so a release carrying all three is the normal path. PR-2 and PR-3 say so in their bodies.

## 4. The import (PR-2)

**Amended (App Overwatch, Q3 = C on #2441, 2026-12-04):** both columns keep `required: true`, so a file without either is refused (`missing_column`) as before; a blank cell in a column the file carries is accepted (the validator skips `missing_required` where a required column states `blankMeans`) and loads as NULL; `describe` marks the column `column`, and the AI prompt says `required column, may be blank`. Where this section or section 7 says otherwise, this line wins.

`apps/web/src/server/pilot/contentImport/specs/templates.ts`:

- `:82` `vocabulary('difficulty', ...)`: drop `required: true`; add `blankMeans: 'not set'`.
- `:84` `integer('duration_minutes', ...)`: drop `required: true`, keep `bound: 'template_duration_minutes'` (1 to 180 when written); add `blankMeans: 'not set'`.
- `session_type` (`:81`) and `intent` (`:85`) stay `required: true`.

What follows from that, with no other code change (OBSERVED):

- The validator no longer refuses a blank cell (`validate.ts:423-425`, `missing_required`) or a file without the column (`validate.ts:146-150`, `missing_column`) for these two. A written value is still checked against the vocabulary and the 1-180 bound.
- The loader writes NULL for a blank once the column is nullable: it reads nullability from the live table (`datasets/templateScriptVersions.ts:217-232`).
- The canonical hash reads a blank and a stored NULL alike (`canonical.ts:70-82`), so re-sending a stored not-set template is not a revision; a package that blanks a written value IS a revision, a new version with null, and the old version keeps its value (R2 versioning).
- The AI intake prompt prints each column as `(required)` or `(optional)` with "Blank means ..." (`aiPrompt.ts:106-111`), so it will say `difficulty (optional) ... Blank means not set.`: the intake no longer asks the AI to fill these two.
- `docs/CONTENT_PACKAGE_CONTRACT.md` is generated from the specs and a test requires it to match (`contentPackageContract.test.ts:110-114`): rows `:522` and `:524` regenerate with `npm run content:describe -- --write`.

Not changed here: the three Backbone exporters (QUESTION 2).

## 5. The edit route and form (PR-3, first half)

- `apps/web/src/server/pilot/workoutTemplateEdit.ts:162`: `difficulty` accepts `null` or blank text as "not set" (stored null), else one of the vocabulary as now. `:163`: `duration_minutes` accepts `null` (`wholeNumber(..., 1, 180, true)`); a number is still 1 to 180. The new version is written by copying the row with the patch laid over it (`:400-405`), so a null is stored as null; `same()`/`comparable()` (`:234-236`) already treat an unchanged null as no edit. Who may edit is unchanged (`route.ts:118-126`; no permission, role or gate change).
- `apps/web/app/coach/workout-templates/TemplateEditForm.tsx`: the Difficulty select (`:247-249`) always offers **"not set"** as its first option (value empty), and choosing it sends `difficulty: null` (`:83`); a template already not set opens on it. Minutes (`:251-254`): an empty box already sends `null` (`numberOrNull`, `:73-77`, `:84`); a line under the box at `--t-md` (19.1px) says "Leave empty for not set." No new control, so no new tap target; the page stays in `kioskTapFloor.test.tsx` (`:168`) unchanged.

## 6. Every reader, and what it shows for null

Search: `grep` over `apps/web/{app,components,src,lib,scripts}` and `infra/azure` for `workout_templates`, `api/pilot/workout-templates`, `WorkoutTemplate`, and `template*.duration_minutes` / `template*.difficulty`, then each hit read; no view or function in `infra/azure` reads the table (grep). A search, so this is the complete list of what that search found, not a proof that nothing else exists.

| # | Reader (OBSERVED) | Today with null | After | PR |
|---|---|---|---|---|
| R1 | Coach page card plaque, `page.tsx:1365` | no plaque | plaque reads "difficulty not set" | 3 |
| R2 | Coach page card facts line, `templateFacts`, `page.tsx:719-725` | length left out | "... -- length not set"; the stale "NOT NULL" comment `:715-717` is corrected | 3 |
| R3 | Opened template's list, `TemplateFacts`, `page.tsx:794`, `:796` | "Not written yet" | "not set" for Difficulty and Minutes only (other rows keep "Not written yet") | 3 |
| R4 | Find a template, `templateMatches`, `page.tsx:733-740` | null searched as empty | unchanged | - |
| R5 | Edit form, `TemplateEditForm.tsx:63-64`, `:83-84`, `:247-254` | a blank option; Save refused by the route | "not set" option; empty Minutes saves | 3 |
| R6 | List read, `listWorkoutTemplates`, `workoutTemplates.ts:161-175` | n/a | unchanged: a difficulty filter (`and difficulty = $3`) does not return a not-set template, which is not "beginner"; `order by session_type, difficulty, name` sorts not-set after the set ones in each session type (Postgres's default NULLS LAST for ascending, UNVERIFIED here; PR-3 adds a pg assertion) | - |
| R7 | Detail read, `getWorkoutTemplateWithItems`, `workoutTemplates.ts:183-189` | passes null | unchanged | - |
| R8 | GET route and reader projection, `route.ts:75-116`, `workoutTemplateProjection.ts:95`, `:97` | passes null to every admitted reader | unchanged | - |
| R9 | **Plan from a template**, `createSessionScriptFromTemplate`, `sessionScriptAuthoring.ts:300-320`, `statedLength` `:118-127` | `stated ?? 0`: the plan states the blocks' end as its length (5 minutes, `DEFAULT_STEP_MINUTES` `:75`, for each step that states none) | QUESTION 1 | 3 |
| R10 | Session scripts page length, `app/coach/session-scripts/page.tsx:637` | shows a plan's length only when stated | unchanged (follows R9) | - |
| R11 | Template edit write and comparison, `workoutTemplateEdit.ts:234-236`, `:400-405` | n/a | null copied and compared as null; no change beyond section 5 | 3 |
| R12 | Content import hash, plan and apply (`canonical.ts`, `datasets/templateScriptVersions.ts`, `plan.ts`) | refused before load | blank = NULL (section 4) | 2 |
| R13 | Other SQL over the table read other columns only: `classPlans.ts:146` (lineage, id, name, active), `athletePlanProgress.ts:213-218` (id, name), `sessionScriptAuthoring.ts:300` (active, superseded_at), `drillLibraryEdit.ts:414-419`, `contentImport/referenceSetsDb.ts:62`, `contentImport/lineage.ts:75`, `contentImport/datasets/trainingTracks.ts:106` | n/a | unchanged | - |
| R14 | Issuing a template, `workoutTemplates.ts:1134` | reads the ITEM's `duration_minutes`, not the template's | unchanged | - |
| R15 | Admin content-import page, `app/admin/content-import/page.tsx:181` | shows versions, not field values | unchanged | - |
| R16 | Backbone exporters: `scripts/backbone-export-amateur-pro.mjs:377-379` refuses a blank with no draft; `backbone-export-youth-recreational.mjs:361-362` and `backbone-export-ft1-track.mjs:354-355` pass a blank through | n/a | QUESTION 2 | - |

Athlete and parent views, exports and formulas: none found. The only callers of `/api/pilot/workout-templates` are `page.tsx:870`, `:909`, `:984` and `TemplateEditForm.tsx:194` (a coach or admin page); the "difficulty" on athlete and parent progression pages is the DRILL's (`app/athlete/progression-intelligence/page.tsx:112`, `app/parent/progression-visibility/page.tsx:58`). No sum, average or comparison of template minutes was found other than R9.

The words: **"not set"**, lower case, as Jason wrote them, one constant `NOT_SET` beside `NOT_WRITTEN_YET` in `apps/web/src/lib/drillPresentation.ts:30` (that file's rule: "One wording, one place"). The floor: "not set" is text, not a colour or mark, so an unknown never looks complete or zero; no new warning, gate, banner or disclaimer. Every new or changed text on this floor page is at least 19.1px (`--t-md`); no tap target is added or shrunk (55px floor kept).

## 7. Tests that fail first

Each is written and run red on the unchanged code before the change that turns it green; the guard tests are also run against a deliberate local mutation (`npm run mutation:prove`) where named.

**PR-1 (migration)**
- `apps/web/src/server/pilot/workoutTemplateNotSetMigration.pg.test.ts` (new; `.pg` suites run in CI's migration gate, not in this container: it has no Postgres):
  - before the migration a NULL difficulty and a NULL duration are refused; after it, both are stored, and `'expert'`, `0` and `181` are still refused (mutation: drop the vocabulary or bound from the new check -> red);
  - every pre-existing row, AI-drafted ones included, keeps its exact values (rows hashed before and after);
  - an insert without `difficulty` stores NULL, not `'intermediate'` (mutation: keep the default -> red);
  - a second apply through the runner changes nothing and passes readiness; a same-named check with a wider rule, or a column still NOT NULL or with a default, is refused by the runner;
  - the migration refuses to run before `workout-template-details`;
  - the check definitions read back still give the import's mirror values (the literals and bounds `contentImportVocabularies.pg.test.ts` parses).
- `apps/web/scripts/pilot-apply-workout-template-not-set-migration.test.ts` (new, a jest unit test as #2419's runner test): `set local lock_timeout = '10s'` is the query right after `BEGIN` and before the SQL; COMMIT only after readiness; a failed readiness or lock timeout rolls back and never commits.
- `apps/web/src/server/pilot/migrationDispatchCoverage.test.ts`: `at('workout-template-not-set')` is after `at('workout-template-details')`.

**PR-2 (import)**
- `contentImportValidate.test.ts`: a blank `difficulty` or `duration_minutes` cell, and a file without either column, give no finding; a blank `session_type` or `intent` is still `missing_required`; `duration_minutes` `0` or `181` and `difficulty` `expert` are still refused.
- `contentImportTemplatesScripts.pg.test.ts` (migration applied): a blank loads as NULL; the same package again is no revision; a value changed to blank makes a new version with NULL and leaves the old version's value.
- `contentImport/aiPrompt.test.ts:100`: the template line now reads `duration_minutes (optional): a whole number, 1 to 180.` and the prompt says "Blank means not set." for both.

**PR-3 (route, form, screens, plan from a template)**
- `TemplateEditForm.test.tsx` (it already runs the route's own parser): `parseWorkoutTemplateEdit` accepts `difficulty: null`, `difficulty: ''` and `duration_minutes: null`, still refuses `0`, `181`, `'ten'` and `'expert'`; choosing "not set" sends `difficulty: null`; clearing Minutes sends `duration_minutes: null`; a not-set template opens on "not set" and an untouched form sends nothing.
- `workoutTemplateEdit.pg.test.ts`: a coach sets either field to not set; the new version stores NULL, the old version keeps its value, the field is labelled as edited; sending null again is no edit.
- `page.test.tsx`: card, facts line and opened list show "not set" / "length not set" / "difficulty not set" and never "null", "undefined", "0 min" or "Not written yet" for these two; replaces the defensive test at `:1990-2005`, which pins "no plaque" (a look-only test, updated in the PR that changes the look).
- `sessionScriptAuthoring.pg.test.ts`: QUESTION 1's answer, for a template with no length.
- `workoutTemplates.pg.test.ts`: a difficulty filter leaves a not-set template out; the list puts it after the set ones.

## 8. PR split, allowlists, sizes and collisions

Sizes are estimates from the edits described (INFERRED), changed lines outside tests. Each PR is a draft built from main after the one before it merges; none is stacked on another branch.

| PR | Allowlist | Non-test size | MIGRATIONS |
|---|---|---|---|
| 0 (this) | `docs/current/NOTSET_WORKOUT_TEMPLATES_PLAN.md` | this file | NONE |
| 1 migration | the SQL file, runner, `apps/web/package.json`, `.github/workflows/apply-migrations.yml`; tests: the new pg test, the new runner test, `migrationDispatchCoverage.test.ts` | about 180 | `workout-template-not-set` |
| 2 import | `contentImport/specs/templates.ts`, `docs/CONTENT_PACKAGE_CONTRACT.md` (generated); tests: `contentImportValidate.test.ts`, `contentImportTemplatesScripts.pg.test.ts`, `contentImport/aiPrompt.test.ts` | about 10 | NONE (depends on PR-1's migration being applied) |
| 3 route, form, screens | `workoutTemplateEdit.ts`, `TemplateEditForm.tsx`, `app/coach/workout-templates/page.tsx`, `src/lib/drillPresentation.ts`, `sessionScriptAuthoring.ts` (QUESTION 1 answered A); tests: `TemplateEditForm.test.tsx`, `page.test.tsx`, `workoutTemplateEdit.pg.test.ts`, `sessionScriptAuthoring.pg.test.ts`, `workoutTemplates.pg.test.ts` | about 45 | NONE (depends on PR-1's migration being applied) |

Two adversarial reviewer subagents review PR-1 (a migration) before READY, given the brief and the diff; one reviewer each for PR-2 and PR-3 (App Overwatch, GO comment).

**Collision check** (2026-12-04, `gh api` file lists of all 30 open PRs): none of the files above is in an open PR except the registration files `apps/web/package.json` (#2432, #2430, #2427, #2426, #2422, #2416, #2414, #2412 and the dependabot PRs) and `.github/workflows/apply-migrations.yml` (#2432, #2427, #2426, #2422, #2412). Those follow the registration exception: add the lines, merge origin/main in before READY, keep both sides. `apps/web/src/design/kioskTapFloor.test.tsx` is in #2417 and this plan does not touch it. Re-checked before each build PR is pushed.

Not in this plan: a create-template route; a "not set" filter or search word; any change to `session_type` or `intent`; the item-level `duration_minutes` (already nullable, `v2 :79`); a backfill; ACTIVE_WORK (App Overwatch writes the row).

## 9. Questions

**QUESTION FOR App Overwatch: Q1. A plan made from a template whose length is not set: what length does the plan state?**

**Answered, App Overwatch on this PR, 2026-12-04 (comment 7420826188): "Q1: A."** Not set stays not set: a template with no length makes a plan with no stated length (`total_minutes` null); a template with a length keeps today's rule. PR-3 builds A.

Official: `createSessionScriptFromTemplate` stores `statedLength(template.duration_minutes, lastEnd)` as the plan's `total_minutes` (`sessionScriptAuthoring.ts:319`); `statedLength` is `max(stated ?? 0, lastEnd)` kept only within 10-300 (`:124-127`), where `lastEnd` is where the plan's blocks end, each step's stated minutes or 5 (`DEFAULT_STEP_MINUTES`, `:75`) when it states none.
- **A (recommended): not set stays not set.** A template with no length makes a plan with no stated length (`total_minutes` null, which the column allows, `pilot_slice_postgres_session_scripts_migration.sql:38`, and the session scripts page shows by leaving the length off, `page.tsx:637`). The blocks keep their times. A template WITH a length keeps today's rule (never shorter than the blocks). About 2 lines.
- **B: keep today's code.** The plan states where its blocks end as its length; with untimed steps that number is built from 5-minute defaults nobody wrote.

Plain: if a coach makes a class plan from a template that has no length, should the plan also say no length (A), or should it show the total of its parts, partly made of 5-minute guesses (B)? A follows your reading: "handles null without inventing a number".
Checked, not answered in: OWNER_DECISIONS.md (OD-2026-11-17-001, "statedLength", "stated length", "not set"), docs/research/, W4_SIZING.md, this lane's brief, this PR's comments (none yet).

**QUESTION FOR App Overwatch: Q2. The Backbone exporters: change them, or leave them?**

**Answered, App Overwatch on this PR, 2026-12-04 (comment 7420826188): "Q2: A."** The three exporters stay unchanged; new blanks come in through the import PR-2 opens.

Official: `scripts/backbone-export-amateur-pro.mjs:377-379` throws when `difficulty` or `duration_minutes` (or `session_type`, `intent`) is blank with no draft ("report it, do not load it blank", citing OD-2026-11-17-001); its `DRAFTS` table (`:119-129`) is the source of drafted values already loaded. The youth-recreational and FT1 exporters pass a blank through (`:361-362`; `:354-355`).
- **A (recommended): leave all three unchanged.** They read the frozen Backbone; the drafts they apply are the values already loaded, which stay; the refusal fires only on a blank the frozen input does not have, so changing it changes no file and no row today. A future content source that leaves these blank goes through the import, which PR-2 opens.
- **B: change the amateur-pro refusal for these two fields only**, so a new blank with no draft exports blank and loads as not set; `DRAFTS` kept as is. About 3 lines plus its test, in PR-2.

Plain: the scripts that turned your frozen material into import files either filled in a missing length or difficulty with a reviewed AI draft or stopped. Those drafts are already loaded and stay. Leave the scripts alone (A, nothing changes), or let the amateur/pro one pass a blank through from now on (B)?
Checked, not answered in: OWNER_DECISIONS.md (OD-2026-11-17-001 and its two "Applied" notes), docs/content-review/amateur-pro/, docs/research/, W4_SIZING.md, this lane's brief, this PR's comments (none yet).

No question for Jason: section 1's reading is App Overwatch's to confirm with him; nothing here needs his choice unless App Overwatch says so.
