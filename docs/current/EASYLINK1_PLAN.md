# EASYLINK-1 plan: a coach records another drill as "an easier option" (CAP-D-011)

Lane EASYLINK-1, App Overwatch brief of 2026-12-09 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). It builds Jason's answer on #2527 (REGLAD-1), 2026-12-09, verbatim
"A: later lane", choosing the option: "a coach or organization admin links drill
X to drill Y of the same gym as "an easier option", with an optional note; staff
only; no order beyond the links coaches write; one new table, its own plan"
(recorded in `docs/current/REGLAD1_PLAN.md` section 9). Not option C: no AI
drafting.

Plan only: nothing is built until a PR comment starting "OVERWATCH: GO".
Base `origin/main` at `311be51`. Labels: OBSERVED (read in code, file:line),
INFERRED, UNVERIFIED.

## 1. What already exists

### 1a. No drill-to-drill "easier" record exists; the page says so

REGLAD-1 (merged as `311be51`) searched for one and found none
(`REGLAD1_PLAN.md` section 1a). Re-checked at `311be51` with a grep of
`infra/azure/*.sql` for `easier`, `regress`, `drill_link`, `easier_drill`: the
only hits are comments in the drill library v3 migration about A/B/C levels.
The repo is the only place searched.

The Regression Library today (OBSERVED):

- `GET /api/pilot/coach/regression-library?drill_id=`
  (`apps/web/app/api/pilot/coach/regression-library/route.ts:24-43`):
  `requireRole(principal, [...COACHING_CONTENT_READER_ROLES])` then
  `requireRole(principal, ['coach', 'organization_admin'])` (`:27-28`); the
  read takes `principal.organizationId` only (`:34`); 404 `DRILL_NOT_FOUND` for
  a drill this gym's drill page would not open (`:36-38`).
- `readEasierOptions` (`apps/web/src/server/pilot/regressionLibrary.ts:130-189`)
  opens the drill with `getDrillWithDetail(organizationId, drillId)`
  (`drillLibraryV3.ts:423-467`: `pilot.drill_library` by organization and id,
  any version, active or not).
- The page (`apps/web/app/coach/regression-library/page.tsx:94-97`) always
  shows: "No drill in this library is recorded as an easier version of this
  one. The library records one easier step per drill: its Easier (A) level."
  This lane fills that place.

### 1b. Which drills a coach or organization admin can open (the rule links follow)

| Kind | Table | What the drill pages show | In the Regression Library? |
|---|---|---|---|
| Reference drill, current version | `pilot.drill_library`, `active and superseded_at is null` | every one, adopted or not, to coach and organization admin (`listDrillLibrary`, `drillLibraryV3.ts:344-402`; `isAuthor`, `app/api/pilot/drill-library/route.ts:90`) | yes: the picker lists these |
| Reference drill, older or withdrawn version | `pilot.drill_library`, superseded or `active = false` | opened by id (`getDrillWithDetail` has no current filter), with the lifecycle words `superseded`, `unavailable`, `newer_version_available`, `newer_version_retired`, `retired` (`listReferenceLifecycles`, `drillLibraryV3.ts:688-760`) | yes, by `?drill_id=`, marked "This is not the current version of this drill." (`page.tsx:85`) |
| Gym-authored operational drill | `pilot.drills` (`pilot_slice_postgres_drills_migration.sql:89-101`), adopted from a reference (`reference_drill_id`) or hand-written | the gym's running card list (`/coach/drills`) | no: no scale levels, no skill, no detail reader there (`REGLAD1_PLAN.md` 1a) |

Every one of these is keyed `(organization_id, drill_id)`: each gym holds its
own copy of the reference library (`pilot_drill_library_pkey`, v3 migration
`:138`), so a drill of another gym is a different row and can never be named
under this gym's organization.

**Proposed rule (Question 1 below, recommended A):** both ends of a link are
`pilot.drill_library` rows of the writer's own organization, and both must be
a CURRENT version (active, not superseded) when the link is written: exactly
the drills the Regression Library picker and the drill page's author list show.
An adopted operational drill is reached through the reference drill it adopted;
a hand-written `pilot.drills` card cannot be linked (it has no Regression
Library entry).

### 1c. Versions, retire and supersede, as recorded

- A drill edit never edits a row: `drillLibraryEdit.ts:453-458` stamps the old
  version `superseded_at` and inserts version n+1 with the same `lineage_id`;
  content import does the same (`contentImport/datasets/drills.ts:602`).
  OBSERVED: no non-test code deletes a `pilot.drill_library` row except
  `scripts/pilot-duplicate-reference-drills.mjs:310` (the 119 duplicate drills,
  OD-2026-10-03-002 section 8).
- "Retired" is the gym's choice to stop running an adopted drill
  (`pilot.drills.active = false`); the reference row is unchanged and its
  lifecycle reads `retired` (`drillLibraryV3.ts:717-726`).
- "Unavailable" is a reference row with `active = false`; "superseded" is a
  row with `superseded_at` set (`:727-728`).

### 1d. Patterns this lane copies

- **Coach-written, organization-scoped record with a guard trigger:**
  `pilot.goal_links` (`infra/azure/pilot_slice_postgres_goal_links_migration.sql`):
  composite keys over `(organization_id, ...)`, a writer-seat check on every
  insert and change, soft removal (`unlinked_at`), the database stamping times.
- **Writer roles:** coach doctrine's `COACH_DOCTRINE_WRITER_ROLES = ['coach',
  'organization_admin', 'admin']` (`src/server/pilot/coachDoctrine.ts:41`);
  `admin` is the legacy row name of organization admin (`roleAlias.ts`).
- **Runner:** `scripts/pilot-apply-goal-links-migration.mjs` and
  `pilot-apply-coach-doctrine-entries-migration.mjs`: one transaction, then
  `set local search_path to pg_catalog` before the readiness read
  (`pilot-apply-goal-links-migration.mjs:128-136`).
- **Registration:** `apply-migrations.yml` option, `for m in` list and `case`
  list; `package.json` `pilot:apply-*` and `test:migrations:*` lines;
  `migrationDispatchCoverage.test.ts` order lines (as SKREG-2a, `f5e8ed3`).
- **Grants:** no table migration under `infra/azure/` grants or revokes on a
  pilot table (grep of `grant`/`revoke` statements at `311be51`; the one hit,
  `session_expiry`, is a data update of `revoked_at`). The new table carries no
  GRANT and no RLS, like every pilot table; its scoping is the organization in
  every key, every foreign key and every query.

### 1e. Every reader and writer of the records this lane touches

| Record | Readers | Writers | Changed by this lane? |
|---|---|---|---|
| `pilot.drill_library` (rows named by a link) | the 50 non-test files a grep for `pilot.drill_library` lists at `311be51`, among them `drillLibraryV3.ts`, `regressionLibrary.ts`, `constraintLibrary.ts`, `workoutTemplates.ts`, `sessionScriptAuthoring.ts`, `athleteDrillExposure.ts`, `drill-library/route.ts`, `drills/promote/route.ts`, `cue-library/route.ts` | `drillLibraryEdit.ts`, `contentImport/datasets/drills.ts` (insert v(n+1), stamp `superseded_at`); `pilot-duplicate-reference-drills.mjs` (delete, APPLY mode only) | **No.** Read only, by two composite foreign keys. No column, trigger or check is added to it |
| `pilot-duplicate-reference-drills.mjs` | reads every foreign key into `pilot.drill_library` from `pg_catalog` (`:148-178`) | — | **No code change.** It accepts a composite `(organization_id, id)` key with `on delete no action` as a reader (`:172-175`), so a duplicate copy that a link names is reported and left alone, never deleted. It refuses any DELETE trigger on a table holding such a key (`:186-193`), so the new table has no DELETE trigger |
| The Regression Library (`regressionLibrary.ts`, its route, its page) | coach, organization admin | — | PR 2 only: the response gains `easier_links`; its other sections, gate and meanings are unchanged |
| Drill scale levels, Constraint Library, Cue Library, training holds | as REGLAD1_PLAN 1c | as REGLAD1_PLAN 1c | No |

## 2. What one entry holds, and its proposed words

One link: "drill Y is an easier option for drill X", in one gym.

| Column | Meaning |
|---|---|
| `organization_id` | the gym; part of the key and of both drill keys |
| `link_id` | uuid |
| `drill_id`, `easier_drill_id` | the two `pilot.drill_library` versions open when it was written (composite foreign keys to `pilot.drill_library(organization_id, drill_id)`, `on delete no action`) |
| `drill_lineage_id`, `easier_lineage_id` | the two drills as a whole, filled by the guard from those rows (the writer cannot send them) |
| `note` | optional, trimmed, at most 300 characters; blank is none |
| `created_by_account_id`, `created_by_role`, `created_at` | who recorded it and when (role `coach`, `organization_admin` or `admin`; time stamped by the database) |
| `removed_by_account_id`, `removed_by_role`, `removed_at` | who removed it and when; null while live |

**Removal is kept, not deleted (the brief asks the plan to decide):** removing
stamps the three `removed_*` columns, and a removed link never changes again; to
link the two drills again a coach records a new link. Why: (1) who said a drill
was an easier option, and who withdrew it, stays answerable, as `goal_links`
(`unlinked_at`) and coach doctrine ("Retire, never delete") keep theirs;
(2) the app has no delete path, and the guard refuses any change but the one
removal. A direct DELETE is not refused by a trigger, because a DELETE trigger
would make `pilot-duplicate-reference-drills.mjs` refuse every run (1e); the
app never issues one.

**What happens to a link when a drill changes** (both ends):

- **A new version of either drill (the old one superseded):** the link belongs
  to the two drills as a whole (their lineages). It shows on every version of
  drill X. Drill Y is shown and opened as its lineage's current version; when
  that is not the version recorded, the entry adds "Recorded on version N."
  Neither drill row is edited; the edit path (`drillLibraryEdit.ts`) is
  unchanged.
- **Drill Y has no current version** (every version withdrawn): the recorded
  version is shown with the drill page's own lifecycle word
  ("Unavailable", "Superseded").
- **Retired** (the gym runs no version): the link stays and shows the drill
  page's lifecycle word for it ("Retired"). No warning, block or automatic
  removal; a coach may remove it.
- **A version row deleted:** refused by the foreign key while any link, live
  or removed, names it; the duplicate-drills tool reports it as read (1e).
- **The gym deleted:** the link goes with it (`on delete cascade` from
  `pilot.organizations`, as every pilot table).

**Proposed words** (UI wording open to change per AGENT_KERNEL "UI and visual
work"):

- Section, where the "No drill ... recorded" line is now:
  **"Easier options coaches recorded"**. Each link: the drill's name (opening
  its own Regression Library entry), its band and lifecycle words as the page
  shows them now, "an easier option, recorded by a coach" (or "by an
  organization admin") "on <date>", the note in quotes when there is one, and a
  "Remove this link" button.
- None recorded: the existing line stays, unchanged.
- Add: **"Add an easier option"**: a drill chooser over the same list the
  picker already fetches (`GET /api/pilot/drill-library`, unchanged), without
  this drill itself; "Note (optional)"; button "Record as an easier option".
  On a version that is not current, in place of the form: "Open the current
  version of this drill to add an easier option."
- Refusals in plain words: "That drill is already recorded as an easier option
  for this one.", "A drill cannot be an easier option for itself.", "Only the
  current version of a drill can be linked."

**No order beyond the links coaches write.** The list is alphabetical by name;
no count, score, rank or "best" is shown. **The chain** (Question 2,
recommended A): the entry lists only the links recorded on this drill; each
named drill opens its own entry, where its own links show, so a chain is only
links followed as written by the coach, one at a time. No read follows a link
past one step, so a loop (X to Y to X) can never run away; such a pair is
allowed and each entry shows what was written on it.

## 3. Who reads and writes

- **Writes (add, remove):** coach and organization admin (`admin` legacy name)
  of the drill's own gym: the roles that read the full current library
  (REGLAD-1's route gate). The route repeats the Regression Library's two
  `requireRole` lines, unchanged, and refuses every other role with 403 before
  any read or body parse. The database guard also refuses an insert or removal
  whose account has no active coach, organization_admin or admin seat in that
  gym on a live account (the `goal_links` seat check, widened to the two
  roles). Any coach or organization admin of the gym may remove any of its
  links; the removal records who.
- **Reads:** through the existing `GET /api/pilot/coach/regression-library`,
  its gate unchanged. Nobody else reads the table: no athlete, family,
  volunteer, staff, board or platform reader; SHADOW does not read it.
- **Organization:** always the principal's; no request field names one; a
  drill or link of another gym answers exactly as one that does not exist
  (404).
- No warning, gate or block is added anywhere; a link never edits either drill;
  drill content keeps its meaning and its owner; scale levels, the Constraint
  Library, the Cue Library, training holds and the Regression Library's other
  sections keep their meaning.
- No audit-event row: the table itself keeps who and when for both the add and
  the removal, and a new audit entity type would widen this lane into the audit
  registry. (Coach doctrine writes one; Overwatch can ask for it in the GO.)

## 4. What will be built: two PRs

### PR 1, EASYLINK-1a: the table, its guard and its runner (no route, no page)

1. `infra/azure/pilot_slice_postgres_drill_easier_links_migration.sql`:
   `pilot.drill_easier_links` as section 2; primary key
   `(organization_id, link_id)`; foreign keys to `pilot.organizations`
   (cascade), to `pilot.drill_library` twice (composite, no action) and to
   `pilot.accounts` (set null, as `goal_links`); checks: role vocabulary, note
   length and not blank, removal columns set together; partial unique index:
   one live link per `(organization_id, drill_lineage_id, easier_lineage_id)`;
   index for the read by `(organization_id, drill_lineage_id)` where live.
   Guard trigger `before insert or update` (no DELETE, 1e): on insert, the
   writer seat; both rows current (`active and superseded_at is null`); the two
   lineages filled from the rows and different; removal columns empty;
   `created_at := now()`. On update: only the removal, once, by a writer seat,
   `removed_at := now()`; a cascade update may only null account columns.
2. `apps/web/scripts/pilot-apply-drill-easier-links-migration.mjs`: one
   transaction; applies the file; `set local search_path to pg_catalog`; reads
   readiness (table, columns, keys, indexes, trigger) and refuses on any
   difference; commits.
3. Registration: `apply-migrations.yml` (option, `for m in`, `case`);
   `package.json` `pilot:apply-drill-easier-links` and
   `test:migrations:drill-easier-links`; `migrationDispatchCoverage.test.ts`
   order lines (after `multiorg`, `drill-library-v3`, `data-retention-deletion`).
4. Tests: `scripts/pilot-apply-drill-easier-links-migration.test.ts` (runner,
   no database) and `src/server/pilot/drillEasierLinks.pg.test.ts` (embedded
   PostgreSQL, CI pg job).

### PR 2, EASYLINK-1b: the writes, the read and the page (after PR 1 merges)

1. `apps/web/src/server/pilot/drillEasierLinks.ts`: `listEasierLinks(org,
   lineageId)` (live links of a drill, each easier drill as its lineage's
   current version, else the recorded one); `addEasierLink(writer, drillId,
   easierDrillId, note)`; `removeEasierLink(writer, linkId)`. Every query names
   the organization; guard errors map to 404 / 409 codes.
2. `apps/web/app/api/pilot/coach/regression-library/easier-links/route.ts`:
   `POST` (body `drill_id`, `easier_drill_id`, `note`) 201; `DELETE
   ?link_id=` 200. The Regression Library's two `requireRole` lines first.
   400 `VALIDATION`, 404 `DRILL_NOT_FOUND` / `LINK_NOT_FOUND`, 409
   `NOT_CURRENT_VERSION` / `SAME_DRILL` / `LINK_EXISTS`.
3. `regressionLibrary.ts`: `readEasierOptions` adds `easier_links` (and
   `lifecycle` words for them through `listReferenceLifecycles`); nothing else
   in it changes.
4. `app/coach/regression-library/page.tsx`: the section, form and remove
   button of section 2.
5. `apiRouteInventory.json` (two entries); module 023 status note.

## 5. File allowlist, size, tests

| PR | File | Kind | Lines (est.) |
|---|---|---|---|
| 1a | `infra/azure/pilot_slice_postgres_drill_easier_links_migration.sql` | new | 150 |
| 1a | `apps/web/scripts/pilot-apply-drill-easier-links-migration.mjs` | new | 150 |
| 1a | `apps/web/package.json`, `.github/workflows/apply-migrations.yml` | shared add-a-line | 5 |
| 1a | `scripts/ci-classify-paths.mjs` | only if the pg suite is not already reached | 0-2 |
| 1a | `docs/current/EASYLINK1_PLAN.md` | this plan | — |
| 1a | tests: `apps/web/scripts/pilot-apply-drill-easier-links-migration.test.ts`, `apps/web/src/server/pilot/drillEasierLinks.pg.test.ts`, `apps/web/src/server/pilot/migrationDispatchCoverage.test.ts` | tests | — |
| 1b | `apps/web/src/server/pilot/drillEasierLinks.ts` | new | 130 |
| 1b | `apps/web/app/api/pilot/coach/regression-library/easier-links/route.ts` | new | 80 |
| 1b | `apps/web/src/server/pilot/regressionLibrary.ts` | edit | 20 |
| 1b | `apps/web/app/coach/regression-library/page.tsx` | edit | 110 |
| 1b | `apps/web/src/server/pilot/apiRouteInventory.json` | shared add-a-line | 40 |
| 1b | `docs/capabilities/modules/023-regression-library.md`, `docs/current/EASYLINK1_PLAN.md` | status, build notes | 5 |
| 1b | tests: `easier-links/route.test.ts`, `drillEasierLinks.test.ts`, `drillEasierLinks.pg.test.ts`, `regressionLibrary.test.ts`, `regressionLibrary.pg.test.ts`, `regression-library/route.test.ts`, `regression-library/page.test.tsx` | tests | — |

About 305 changed lines outside tests in 1a and about 385 in 1b. No
navigation file changes (the page and its door already exist).

**Named pass/fail tests:**

- **1a:** `apps/web/scripts/pilot-apply-drill-easier-links-migration.test.ts`
  (`npx jest scripts/pilot-apply-drill-easier-links-migration.test.ts` from
  `apps/web`): passes only if the runner opens one transaction, pins
  `search_path` to `pg_catalog` before its readiness read, commits only on a
  complete readiness, and rolls back on each missing piece. The pg suite (CI
  `pg` job; this container has had no working embedded Postgres, REGLAD-1 PR
  body) proves on a real database: another gym's drill id refused (foreign
  key), a superseded or inactive version refused, the same lineage refused, a
  duplicate live link refused, a writer without a coach or organization admin
  seat in that gym refused (athlete, parent, staff, another gym's coach), a
  removal final, a change of any other column refused, a version row with a
  link not deletable, and the organization delete cascading.
- **1b:** `apps/web/app/api/pilot/coach/regression-library/easier-links/route.test.ts`:
  the role matrix (coach, organization_admin, admin 2xx; board, athlete,
  parent, volunteer, staff, platform_owner 403 before any read or body parse),
  the principal's organization only, and each refusal code.

**New routes:** `POST` and `DELETE /api/pilot/coach/regression-library/easier-links`
(coach, organization_admin, admin), in PR 1b. `GET
/api/pilot/coach/regression-library` keeps its gate and gains one field.
**New page:** none. **Migration:** `drill-easier-links` (one new table,
`pilot.drill_easier_links`), in PR 1a; Overwatch applies it on staging after
merge, production only in a release. No role, gate or permission changes.

## 6. Questions

**QUESTION FOR App Overwatch: which drills may a link join?**
- **A (Recommended):** reference drills of the gym's own library
  (`pilot.drill_library`), both a current version when written: the drills the
  Regression Library picker and the drill page's author list show. Adopted
  operational drills are reached through the reference they adopted.
- **B:** A, plus hand-written operational drills (`pilot.drills`) as the easier
  option. A second kind of id in the table and the read; more than 400 lines in
  1b; those drills have no Regression Library entry to open.
Plain English: can coaches link only library drills, or also drills the gym
typed in itself?
Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched easier,
regress, later lane, drill link), `docs/current/REGLAD1_PLAN.md` sections 7
and 9, this lane's brief, `docs/current/CLOUD_LANE_RULES.md`, `docs/research/`
(searched easier, regress). The W4 sizing file does not carry this item.

**QUESTION FOR App Overwatch: how far does an entry follow links?**
- **A (Recommended):** one step: the links recorded on this drill; each named
  drill opens its own entry. A loop cannot run away because no read follows a
  link past one step.
- **B:** the chain followed as written: under each easier option, its own
  recorded easier options, and so on, each drill shown at most once (a drill
  already shown ends that branch). More reading, more lines.
Plain English: show only the drills coaches linked to this one, or keep going
down the links?
Checked, not answered in: the same sources as above.

## 7. Files other open PRs hold

Read over REST at plan time: #2522 (ATHL-1, `docs/current/ATHL1_PLAN.md`),
#2479 (PMD-1, `docs/current/PMD1_PLAN.md`), #2408 (`docs/current/FLOORCARD_PLAN.md`),
#2364 (`docs/research/claude-science/2026-12-02-punch-recognition-plan.md`).
None touches a file above. Shared add-a-line files (`package.json`,
`apply-migrations.yml`, `migrationDispatchCoverage.test.ts`,
`apiRouteInventory.json`): origin/main merged in before READY, both sides kept.

## 8. Build notes, PR 1a (after "OVERWATCH: GO", 2026-12-09T19:08Z)

- Overwatch answered both section 6 questions **A**: links join reference
  drills of the gym's own library, both current when written (hand-written
  `pilot.drills` are a later step if Jason asks); an entry shows one step, the
  links recorded on that drill, and no read follows links further.
- **The guard names the writer roles itself.** The first pg run showed that a
  seat check written only as "a seat of the row's role" admitted a parent seat
  writing as `parent`; only the role CHECK stopped it (BEFORE triggers run
  ahead of CHECK constraints). Both seat checks now also require
  `om.role in ('coach', 'organization_admin', 'admin')`.
- **Finding, not this lane's to fix:** on the full migrated schema,
  `pilot-duplicate-reference-drills.mjs` already refuses every run with
  `UNKNOWN_TRIGGER` naming `independent_executions.trg_independent_executions_guard`
  (a DELETE trigger on a table keyed to `pilot.drills`, merged before this
  lane; the tool's rule at `:186-193`). OBSERVED in this lane's pg suite on
  embedded PostgreSQL, not checked on staging or production. The pg suite
  proves a link leaves that answer exactly as it was, and, with that one
  trigger dropped and restored inside the disposable database, that the tool
  counts a link (live or removed) as a read of the copy it names: that copy is
  refused, an unread copy is still deleted.
- Size as built: migration 207 lines (most of them comments), runner 178,
  registration 5; about 390 changed lines outside tests, over the planned 305
  because of the comment blocks the migration and runner carry, as goal-links'
  do.
- Reviewer 1 (who can read and write what) found no way past the rules and
  three test gaps where a broken guard would also pass: a forged removal time,
  the cascade branch, and removal by a switched-off seat or dead account. All
  three now have tests. Also taken: the guard locks both drill rows `for share`
  first, so a drill edit racing a link insert waits instead of superseding the
  version between read and commit. For PR 1b: `link_id` is unique only within a gym
  (primary key `(organization_id, link_id)`), so the removal and every read
  filter on the principal's organization as well as the id. Answered, not
  changed: readiness checks the guard by its refusal names, not its whole
  body, the same limit goal-links' and coach doctrine's runners accept.
- Reviewer 2 (existing readers and writers keep their meaning) found nothing
  important: the only writers of `pilot.drill_library` stamp `superseded_at` and
  insert a new version; the only delete is the duplicate-drills tool; the
  cleanup scripts and gym deletion still work; the duplicate-tool finding above
  is accurate; the lineage rule holds. Its nit, taken: the two drill rows are
  locked in one statement in `drill_id` order, the order content import locks
  them (`contentImport/datasets/drills.ts:340-349`), so a link insert and an
  import cannot deadlock on them.

## 9. Build notes, PR 1b (after 1a merged as 7a4c6e9 and was applied on staging)

- Built as section 4, PR 2: `drillEasierLinks.ts` (list, add, remove), `POST`
  and `DELETE /api/pilot/coach/regression-library/easier-links`,
  `easier_links` in the Regression Library read, the page section, two
  inventory entries, the module 023 note. No migration, no role, gate or
  permission change: the new route repeats the Regression Library route's two
  `requireRole` lines.
- **A failed links read is not "none recorded".** `easier_links` is `null`
  when its read fails (logged with the error code only), and the page says
  "The easier options coaches recorded could not be read." instead of the
  "No drill ... recorded" line; the rest of the entry still shows, as a failed
  label read does today.
- **The add form leaves out** this drill and the drills already linked to it
  (both answer 409 anyway). The chooser is the list the page already fetches
  (`GET /api/pilot/drill-library`, unchanged): current versions only.
- **A linked drill opens its own entry on this page** (a button that reads its
  entry), not `/coach/drills`: the plan's "opening its own Regression Library
  entry". Its entry shows only its own links; nothing follows a link further.
- **A deadlock or serialization failure** (`40P01`, `40001`) answers 409 with
  "Reload and try again." and no code, as goal links do; the plan named no code
  for it.
- **Size:** about 470 changed lines outside tests, over the planned 385: the
  two inventory entries are 60 lines of the shared JSON's format, and the page
  section 121.
- **Reviewer 1** (access across gyms and roles) found nothing important. Its
  nits, answered: any coach or organization admin of the gym may remove a link
  another recorded (section 3 allows it; the row records who); the two
  foreign-key entries in the error map cannot fire on an insert (the guard
  refuses another gym's drill first) and stay as a fallback.
- **Reviewer 2** (existing meanings, versions) found one important issue,
  fixed: the same-skill band's "none is recorded as an easier version of it"
  became false once a listed drill is also linked; it now reads "being listed
  here does not record one as an easier version of it". Also fixed, each with a
  page test watched red: a write returning after the coach opened another drill
  no longer takes them back; a failed reload after a write drops the entry
  instead of leaving the removed link on screen. Answered, not changed: the "No
  drill ... recorded" line keeps its second sentence (the brief keeps the line
  as it is); a withdrawn newest version shows the version recorded with the
  drill page's own lifecycle word for it (section 2); a stale chooser answers
  "Only the current version of a drill can be linked." (the plan's words).
