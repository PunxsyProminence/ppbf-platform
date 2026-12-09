# REGLAD-1 plan: the easier options the library already records, for one drill (CAP-D-011)

Lane REGLAD-1, App Overwatch brief of 2026-12-09 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Plan only: nothing is built until a PR comment starting
"OVERWATCH: GO". Base `origin/main` at `ebb1a73`.

Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED.

## 1. What already exists

### 1a. The finding the brief asked for first: no drill-to-drill "easier" link is recorded

Searched (grep over `infra/azure/*.sql` and `apps/web/{src,app,components,lib}`,
non-test): `regress`, `easier`, `progression_(to|from|of)`, `next_drill`,
`parent_drill`, `child_drill`, `related_drill`, `drill_family`, `family_id`,
`variation_of`, `prerequisite_drill`, `builds_on`. No column, table or code links
one drill to another drill as an easier (or harder) version of it. The repo is
the only place searched; the drives were not.

Every drill-to-something relation that IS recorded, and what it means:

| Relation | Where | What it means | An easier drill? |
|---|---|---|---|
| Scale levels A / B / C of one drill | `pilot.drill_scale_levels` (`infra/azure/pilot_slice_postgres_drill_library_v3_migration.sql:142-165`), named by `scaleLevelName` (`apps/web/src/lib/drillPresentation.ts:87-98`): Easier (A), Standard (B), Harder (C) | B is the drill as designed and the one starting point (`:157`, check `is_starting_point -> B`); A is "simplified picture, controlled success" of the SAME lesson (`:38-39`) | One easier step, inside the same drill. The migration says A/B/C is deliberately NOT a difficulty ladder (`:44-46`) and that A stays available at every difficulty (`:30-35`). OBSERVED |
| `difficulty` band of a drill | `pilot.drill_library.difficulty` (`:94`), check `beginner, intermediate, advanced, elite` (`:253-256`); the drill page lists them in that order (`apps/web/app/coach/drills/page.tsx:46`) | "what the drill REQUIRES to be attempted at all ... fixed at authoring" (`:14-18`); "the authoring-time prerequisite band ... NOT a scale filter" (`apps/web/src/server/pilot/drillLibraryV3.ts:301-304`) | Not a link between drills. Two drills of the same skill with different bands are related only by reading both rows. Many bands were AI-drafted and labelled (OD-2026-11-12-005 ruling 3, as applied at `docs/current/OWNER_DECISIONS.md:6613`). OBSERVED |
| Primary skill | `pilot.drill_library.skill_id` (`:95`) | the drill's one primary owner (`drillLibraryV3.ts:306-313`) | Not an order |
| Secondary skills | `pilot.drill_secondary_skills` (`infra/azure/pilot_slice_postgres_drill_secondary_skills_migration.sql:1-13`) | zero-to-many further skills a drill trains | Not an order |
| Skill family prerequisites | `SKILL_FAMILY_PREREQUISITES` (`apps/web/src/server/pilot/skillFamilies.ts:91-104`), from the registry's Skill_Index (OD-2026-10-04-005); family membership `FAMILY_MEMBER_CODES` (`:192`) | which skill FAMILY comes before which (e.g. SKILL-02 needs SKILL-01). SKILL-11 and SKILL-12 run across all families and keep the registry text verbatim (`:78-86`) | A family-to-family order, not drill-to-drill. "There is no 67-node prerequisite graph in code" (`OWNER_DECISIONS.md:7896`) |
| Versions | `lineage_id`, `version`, `supersedes_drill_id` (`v3 migration :86-89`; `pilot_slice_postgres_drill_versioning_migration.sql:15-19`) | the same drill edited (v(n+1)) | No: same drill, later wording |
| Operational -> reference | `pilot.drills` pointing at the reference version it adopted (OD-2026-09-19-001 W-D4B item 1) | the gym's running copy of the same drill | No |

Gym-authored operational drills (`pilot.drills`) carry no scale levels, no
skill and no link to another drill (`infra/azure/pilot_slice_postgres_drills_migration.sql:89-101`;
CONSTR-1 plan section 1). They have nothing to read here and do not appear.

So, honestly: **the library records exactly one easier step per drill (its A
level), and nothing below it.** What else can be read from recorded rows,
without inventing an order, is (1) other drills that share the drill's primary
skill and sit at an earlier recorded difficulty band, and (2) the names of the
skill families the registry says come before this drill's family. Neither is
recorded as "an easier version of this drill", and the screen says so.

A coach-authored "easier drill" link would be new content and a new table: that
goes to Jason as a question (section 7), not built here.

### 1b. The readers this view reuses, and the gate it copies

- **One drill:** `getDrillWithDetail(organizationId, drillId)`
  (`drillLibraryV3.ts:423-467`), the author read behind
  `GET /api/pilot/drill-library?drill_id=` (`app/api/pilot/drill-library/route.ts:96-98`).
  It returns the version's three scale levels, `authoring_state` per level, and
  `field_drafts` (draft state per field and per level, `:463`). Organization in
  the `where`, no other.
- **Drills of the same primary skill:** `listDrillLibrary(organizationId, { skillId })`
  (`drillLibraryV3.ts:344-402`), the author list behind the drill page: the
  CURRENT version of each drill (`active and superseded_at is null`, `:364-365`),
  organization-filtered, adopted or not, `skillId` = primary owner only.
- **Where each drill stands in the gym:** `listReferenceLifecycles`
  (`drillLibraryV3.ts:688`), shown to authors on the drill page.
- **Skill families:** `SKILL_FAMILY_NAMES`, `SKILL_FAMILY_PREREQUISITES`,
  `FAMILY_MEMBER_CODES` (`skillFamilies.ts:53,91,192`), static code.
- **The gate** is the Constraint Library's, unchanged:
  `requireRole(principal, [...COACHING_CONTENT_READER_ROLES])` then
  `requireRole(principal, ['coach', 'organization_admin'])`
  (`app/api/pilot/coach/constraint-library/route.ts:23-26`), because the
  drill-library route hands the whole current library, adopted or not, only to
  coach and organization admin (`isAuthor`, `drill-library/route.ts:90`); every
  other reader role there reads adopted drills only, athlete-safe. Page:
  `RoleSessionGate allowedRoles={['coach', 'admin']}` as
  `app/coach/constraint-library/page.tsx:98` and `/coach/drills`
  (`app/coach/drills/page.tsx:1664`). No new reader role, no role change.

### 1c. Every reader and writer of the records reused (non-test grep)

| Record | Readers | Writers |
|---|---|---|
| `pilot.drill_scale_levels` | `drillLibraryV3.ts` (`getDrillWithDetail`, athlete detail reads), `constraintLibrary.ts`, `drillDetailView.ts` / `DrillDetail.tsx` (render), `contentImport/warnings.ts`, `scripts/pilot-check-reference-content.mjs`, `src/testing/legacyLoaderGolden*` | `drillLibraryEdit.ts` (v(n+1) copy), content import (`contentImport/specs/drills.ts`, `datasets/drills.ts`, `vocabularies.ts`), the two migration runners (DDL) |
| `pilot.drill_library.difficulty`, `.skill_id` | `listDrillLibrary` (drill page filters), `getDrillWithDetail`, `workoutTemplates.ts`, `assignmentDrillInstruction.ts`, `drills/promote/route.ts`, `athleteDrillExposure.ts`, `contentImport/aiPrompt.ts`, `admin/content-import/route.ts` | content import; `drillLibraryEdit.ts` |
| `SKILL_FAMILY_PREREQUISITES` / `FAMILY_MEMBER_CODES` | `skillProgressionOrder.ts` (athlete skill-progression route), `drillLibraryV3.ts` (`familyId` filter), `athleteDrillExposure.ts`, `contentImport/{warnings,referenceSets,prepare}.ts` | none (code constants) |
| Constraint Library (`constraintLibrary.ts`), Cue Library (`listCueLibrary`, `drillLibraryV3.ts:845`), training holds (`trainingHolds.ts`) | not read or changed by this lane | — |

This lane writes nothing and edits none of the files above: it imports the
three readers and the static family tables as they are.

## 2. What one entry holds, and its proposed words

One drill, chosen by a coach. The page shows, top to bottom (proposed words in
quotes; UI wording is open to change per AGENT_KERNEL "UI and visual work"):

1. The drill's name, discipline, category, difficulty band, and where it stands
   in the gym (the drill page's lifecycle label). If the version is not the
   current one: "A newer version of this drill exists."
2. **"As designed: Standard (B)"**: the B level's demand, constraint, contact
   level and watch point, as the drill detail shows them; "Draft, not
   floor-validated" where `authoring_state` or `field_drafts.scale_levels.B`
   says so (the drill page's own rule).
3. **"One step easier, inside this drill: Easier (A)"**: the same fields for A.
   No A row: "No easier level is recorded for this drill."
4. Always: **"No drill in this library is recorded as an easier version of this
   one. The library records one easier step per drill: its Easier (A) level."**
5. **"Same skill, earlier difficulty band"** (subject to the Overwatch question,
   section 7): current drills of this gym whose primary skill is this drill's,
   at a band before this drill's, grouped by band from the nearest band down,
   alphabetical inside a band. Each: name (link to `/coach/drills?drill_id=<id>`,
   which opens it, `drills/page.tsx:774`), band, category, lifecycle. Intro
   line: "Difficulty is what a drill needs before it can be tried, not how hard
   a level is run. These drills are listed because their records share this
   drill's skill; none is recorded as an easier version of it, and the order is
   only the band." No primary skill: "This drill has no primary skill recorded,
   so no same-skill drill can be read." None found: "No drill of this skill is
   recorded at an earlier band."
6. **"What this skill's family needs first (skill registry)"**: "<family name>
   needs: <prerequisite family names>." For SKILL-11 / SKILL-12: "<family name>
   runs across all families; the registry says: '<verbatim text>'." For SKILL-01:
   "Nothing comes before <family name> in the registry." A code in no family:
   "This drill's skill is not in a skill family yet." Names only; no drills
   listed under them.

Nothing is counted, scored or ranked; Harder (C) is not shown here (the drill
detail has it).

Choosing the drill: the page lists the drills the author list already returns
(`GET /api/pilot/drill-library`, unchanged) with a name search, as the drill
page does; the chosen drill also opens from `?drill_id=`.

## 3. Who reads and writes

- **Reads:** coach, organization admin (and the legacy `admin` row name,
  `roleAlias.ts`), in their own organization only. Board, athlete, parent /
  guardian, volunteer, staff and platform_owner get 403 before any read.
- **Writes:** nobody. Read-only.
- Athletes and families see nothing new. No warning, gate or block is added.
  Drill scale levels, the Constraint Library, the Cue Library and training holds
  keep their meaning: nothing that reads or writes them changes.
- Drafts and unadopted drills: authors already see every current drill, adopted
  or not, with draft marks, on `/coach/drills`; this view shows them to the same
  two roles only, with the same draft and lifecycle words. Another gym's drill
  cannot appear: every read takes `principal.organizationId` and the route reads
  no organization parameter.

## 4. What will be built

1. `apps/web/src/server/pilot/regressionLibrary.ts`: `readEasierOptions(organizationId, drillId)`
   composes `getDrillWithDetail`, `listDrillLibrary({ skillId })`,
   `listReferenceLifecycles` and the family tables into the entry above; a pure
   `earlierBandDrills(drill, rows)` (exclude the drill itself and its lineage;
   keep bands strictly before the drill's in the check order; group nearest
   first) exported for its test. A band outside the four values: the section
   says "This drill's difficulty band is not one the library orders." and lists
   nothing.
2. `apps/web/app/api/pilot/coach/regression-library/route.ts`:
   `GET ?drill_id=` with the Constraint Library's two gates; missing `drill_id`
   400; not found 404 `DRILL_NOT_FOUND` (the drill-library route's answer).
3. `apps/web/app/coach/regression-library/page.tsx`: picker + entry, design
   system classes, 55px tap floor, 19.1px text minimum.
4. One door line in `apps/web/components/buildingMap.ts` (room `floor`, roles
   `['coach', 'admin']`, beside the Constraint Library) and the path added to
   `drill-cabinet` in `apps/web/components/roomPlaces.ts`.
5. Registration: `apiRouteInventory.json` entry; `package.json`
   `test:migrations:regression-library` line; `scripts/ci-classify-paths.mjs`
   if the pg suite needs it (as CONSTR-1).
6. `docs/capabilities/modules/023-regression-library.md` status rows.

## 5. File allowlist, size, test

| File | Kind | Lines (est.) |
|---|---|---|
| `apps/web/src/server/pilot/regressionLibrary.ts` | new | 140 |
| `apps/web/app/api/pilot/coach/regression-library/route.ts` | new | 40 |
| `apps/web/app/coach/regression-library/page.tsx` | new | 190 |
| `apps/web/components/buildingMap.ts`, `apps/web/components/roomPlaces.ts` | shared add-a-line | 4 |
| `apps/web/src/server/pilot/apiRouteInventory.json`, `apps/web/package.json`, `scripts/ci-classify-paths.mjs` | shared registration | 32 |
| `docs/capabilities/modules/023-regression-library.md` | status rows | 8 |
| `docs/current/REGLAD1_PLAN.md` | this plan | — |
| tests: `apps/web/src/server/pilot/regressionLibrary.test.ts`, `apps/web/src/server/pilot/regressionLibrary.pg.test.ts`, `apps/web/app/api/pilot/coach/regression-library/route.test.ts`, `apps/web/app/coach/regression-library/page.test.tsx`, and any existing nav test that lists the drill-cabinet doors | tests | — |

About 410 changed lines outside tests, about 375 without the registration
lines. One PR; no split.

**The named pass/fail test:**
`apps/web/app/api/pilot/coach/regression-library/route.test.ts`, run with
`npx jest app/api/pilot/coach/regression-library/route.test.ts` from `apps/web`.
It passes only if coach, organization_admin and admin get 200 and board,
athlete, parent, volunteer, staff and platform_owner get 403 before any read;
the reader is called with the principal's organization and no other; a missing
drill answers 404; and `earlierBandDrills` keeps a same-skill `beginner` drill
for an `intermediate` drill, drops a same-skill `advanced` drill and the drill's
own lineage. The pg suite (CI `pg` job; this container has no Postgres,
UNVERIFIED here) proves on a real database that another organization's drill,
a superseded version and an inactive version never appear in the same-skill
list.

**Route:** `GET /api/pilot/coach/regression-library` (coach,
organization_admin, admin). **Page:** `/coach/regression-library` (coach,
admin). **Migration:** none; no new table.

## 6. Later steps (module 023, not in this lane)

Named so they are not mistaken for built: a coach-authored link from a drill to
an easier drill (section 7 question); the link from an athlete's limiter,
injury or failure to the regression a coach chose (no record carries it today:
limiter hierarchy CAP-D-013 is NOT BUILT, and training holds regress intensity,
not skill content, `trainingHolds.ts:21-26`); using secondary skills.

## 7. Questions

**QUESTION FOR App Overwatch: beyond the drill's own Easier (A) level, which recorded relations does the view show?**
- **A (Recommended):** A level, the "nothing below A is recorded" line, same
  primary skill at an earlier difficulty band, and the names of the family's
  registry prerequisites (no drills under them). Everything shown is a recorded
  row; the band order is the vocabulary order the schema check and drill page
  already use.
- **B:** A level and the "nothing below A" line only. Smallest and safest; the
  coach learns little the drill detail does not already show.
- **C:** A, plus the current drills of each prerequisite family listed under it.
  More to read; long lists for SKILL-01.
Plain English: should the page stop at the drill's own easier level, or also
point to other drills whose records share its skill?
Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched
regress, ladder, difficulty, prerequisite, variation), `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md`,
`docs/current/CLOUD_LANE_RULES.md`, this lane's brief, `docs/research/` (searched
regress). The W4 sizing file does not carry this item.

**QUESTION FOR Jason: should coaches be able to record, on a drill, another drill as an easier option for it?**
- **A (Recommended), a later lane:** a coach or organization admin of the gym
  links drill X to drill Y of the same gym as "an easier option", with an
  optional note; staff only; no order beyond the links coaches write; one new
  table, its own plan.
- **B:** no; the A level, the difficulty band and the skill registry are enough.
- **C:** a content lane drafts links from the owner sources, labelled AI draft,
  for a coach to approve, then A.
Plain English: today each drill has one built-in easier version. Do you want
coaches to be able to say "if this is too hard, use that drill instead"?
Checked, not answered in: the same sources as above. Not built in this lane
whatever the answer.

## 8. Files other open PRs hold

Read over REST at plan time: #2523 (PRESS-1: its route, lib, tests,
`package.json`, `apiRouteInventory.json`, its plan; page and nav lines later),
#2522 and #2479 (plan docs only), #2408, #2364. CHANGED-1 has no PR open at plan
time. None touches a file above except the shared add-a-line files
(`package.json`, `apiRouteInventory.json`, `buildingMap.ts`, `roomPlaces.ts`).
Before READY this lane merges origin/main in and keeps both sides.

## 9. Build notes (after "OVERWATCH: GO", 2026-12-09)

- Overwatch picked option A of the section 7 question, and asked that a band
  carry its AI-draft label wherever the drill page shows it: the chosen drill's
  band and each listed drill's band carry the drill page's draft mark (or "draft
  status not checked" when no label row records it).
- `scripts/ci-classify-paths.mjs` is not changed: `apps/web/src/server/pilot/`
  is already a pg-suite path there.
- Size as built: about 525 changed lines outside tests (module about 190, page
  about 250, route about 40, registration and nav about 35, module doc 9), over
  the planned 410. Said in the PR.
- Reviewer finding, fixed: the page intro and the door hint said "the easier
  options the drill library records, step by step down from it", which framed
  the band and family records as easier steps. They now read "what the drill
  library records about easier options: its own Easier (A) level, and related
  records named as what they are". The no-family line reads "No skill family
  owns this drill's skill." (UNMAPPED_SKILL_CODES are approved to stay
  unmapped, so "yet" promised a mapping nobody decided.)
- Jason's answer to the section 7 question, as relayed by App Overwatch on the
  PR, 2026-12-09, verbatim: "A: later lane". Coach-authored easier-drill links
  (a coach or organization admin links drill X to drill Y of the same gym as
  "an easier option", optional note, staff only, no order beyond the links
  coaches write, one new table) are a separate lane with its own plan after
  this PR merges. Not built here. The page keeps the line "No drill in this
  library is recorded as an easier version of this one", which that lane will
  later fill.
