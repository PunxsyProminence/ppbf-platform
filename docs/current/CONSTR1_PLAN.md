# CONSTR-1 plan: a Constraint Library over the drills' own scale levels (CAP-F-007)

Lane CONSTR-1, App Overwatch brief of 2026-12-09 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Plan only: nothing is built until a PR comment starting
"OVERWATCH: GO". Base `origin/main` at `a448f67`.

Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED.

## 1. What already exists

**The record.** `pilot.drill_scale_levels`, one row per drill version and level
A/B/C, with `constraint_applied text` beside `demand_description`,
`contact_level`, `coach_watch_point`, `authoring_state`
(`apps/web/src/server/pilot/drillLibraryV3.ts:61-71`, field list `:242-243`;
owned by `infra/azure/pilot_slice_postgres_drill_library_v3_migration.sql`).
Keyed by `(organization_id, drill_id)` of one drill VERSION; every read filters
by `organization_id`. Levels are named on screen by `scaleLevelName`
(`apps/web/src/lib/drillPresentation.ts:85-96`): Easier (A), Standard (B),
Harder (C). OBSERVED.

**Gym-authored drills carry no scale levels.** `pilot.drills` (the gym's
operational drills, promoted or written here) has no scale-level or constraint
column (`infra/azure/pilot_slice_postgres_drills_migration.sql:89-101`). A
library drill a coach edits in the app becomes v(n+1) of the same
`pilot.drill_library` lineage with its scale levels re-minted
(`apps/web/src/server/pilot/drillLibraryEdit.ts:22-48`). So every constraint in
the gym is a `constraint_applied` on a `pilot.drill_library` version. OBSERVED.

**Constraints that are not in `constraint_applied`.** Ruling Q-79 A
(`docs/current/OWNER_DECISIONS.md:7703`) put the 19 LR-114 "constraint rows"'
Constraint into `standard_setup`. This plan reads `constraint_applied` only, as
the brief says; those 19 stay on their drills' Setup and do not appear in the
new view. INFORMATION, not a question. The import warning notes
`constraint_applied` was blank on 357/357 seeded scale levels at the time it was
written (`apps/web/src/server/pilot/contentImport/warnings.ts:16`); how many are
filled now is UNVERIFIED (no database access from this session), so the view
counts and says how many levels have none.

**Every reader and writer of drill scale levels** (grep of the repository,
non-test, for `drill_scale_levels` and `constraint_applied`):

| Where | Reads / writes | Who reaches it |
|---|---|---|
| `drillLibraryV3.getDrillWithDetail` (`:423-468`, scale read `:433-438`) | reads all three levels of one version | `GET /api/pilot/drill-library?drill_id=` for coach and organization admin (`app/api/pilot/drill-library/route.ts:86,96-98`); `drills/promote/route.ts:88`; `workoutTemplates.ts:390,555,567,584,696`; `assignmentDrillInstruction.ts:166` |
| `drillLibraryV3.getAthleteDrillDetailForOpenWork` / `getAthleteDrillDetail` (`:1272-1360`, scale read `:1329-1333`) | reads levels of an ADOPTED reference, athlete-safe fields | drill-library route non-author branch (`route.ts:98`); `assignmentDrillInstruction.ts:168-169,200-201` |
| `drillLibraryEdit.ts:60,321,474` | writes: copies levels onto v(n+1) with edited `constraint_applied` | `PATCH /api/pilot/drill-library` (coach, organization admin) |
| content import (`contentImport/datasets/drills.ts:90`, `specs/drills.ts:90-114`, `warnings.ts:167`, `vocabularies.ts:72,83`) | writes on import | import scripts, never a route |
| `scripts/pilot-check-reference-content.mjs:106`, the two migration runners | count / DDL | operators |
| `components/drills/drillDetailView.ts:169,210`, `DrillDetail.tsx:314-326`, `DrillEditForm.tsx:54` | render / edit form | `/coach/drills` (RoleSessionGate coach, admin: `app/coach/drills/page.tsx:1680`) and the athlete drill screens |

**The Cue Library, the pattern this copies.** `listCueLibrary`
(`drillLibraryV3.ts:845-863`): cues on the CURRENT version of each drill
(`active and superseded_at is null`), organization-filtered, no store of its
own. Route `GET /api/pilot/coach/cue-library`
(`app/api/pilot/coach/cue-library/route.ts:24-53`), page
`app/coach/cue-library/page.tsx` (RoleSessionGate coach, admin, `:73`), each
cue's drill name linking to `/coach/drills?drill_id=<id>` (`:155`), which opens
that drill (`app/coach/drills/page.tsx:773-794`). Nothing here changes it.

**The gate the drill pages use for the full current library.** The
drill-library route admits `COACHING_CONTENT_READER_ROLES` (eight roles,
`src/server/pilot/coachingContentAccess.ts:93-102`), then hands the full current
library -- every current version, adopted or not, with its lifecycle -- only to
coach and organization admin (`isAuthor`, `drill-library/route.ts:86`, with
`admin` the legacy name, `roleAlias.ts`). Every other reader gets only drills the
gym adopted, in the athlete projection (`route.ts:94-98,154-170`). The
`/coach/drills` page is behind RoleSessionGate `['coach','admin']`
(`page.tsx:1680`). OBSERVED.

**Finding, not fixed here (INFORMATION).** The Cue Library route hands the full
`listCueLibrary` (every current drill, adopted or not, with `evidence_note`) to
parent, volunteer, staff and platform_owner; only athletes get the narrowed
list (`cue-library/route.ts:46-49`). The drill-library route narrowed the same
four roles to adopted drills in issue #1475 Part D (`route.ts:73-80`). This lane
does not touch the Cue Library; Overwatch may want its own item for it.

**Module 060** (`docs/capabilities/modules/060-constraint-library-engine.md`):
a scaffold with Status DRAFT, Code none, empty Intent, and the six unticked
acceptance items. It describes no engine beyond its name.

## 2. What an entry holds, and its words (proposed)

One entry per constraint text. Texts are grouped when they are equal after
trimming spaces at both ends and ignoring letter case; any other difference in
wording is a different entry. No category, ranking or count of use; entries are
in alphabetical order of their text. No AI.

- **The constraint**, as written (the first spelling in alphabetical order).
  When the group holds more than one spelling: "Also written as: “…”".
- **Where it is used**, one line per drill level, ordered by drill name then
  level:
  `<drill name, a link to /coach/drills?drill_id=<id>> · Easier (A) · <discipline> / <category> · <adoption words>`
  then, as the drill page shows them to a coach:
  - ` · draft, not floor-validated` when the level's `authoring_state` is not
    `authored` (the words of `DrillDetail.tsx:314-316`);
  - the AI-draft mark "DRAFT, FOR COACH REVIEW" when that level's label says
    draft, and "(draft status not checked)" when nothing records it: the
    version's label row is silent on the level, the version has no label row,
    or the read failed -- the same rule and words as the drill page
    (`drillFieldDrafts`, `drillLibraryV3.ts:523-538`; `DraftMark`,
    `DrillDetail.tsx:369-381`; `sessionScriptWords.ts:107-109`; for a version
    with no label row the drill page says it once under its header,
    `DrillDetail.tsx:116-117,167`, and this view says it on each level line).
    Built 2026-12-09: the plan first read "nothing when the version has no
    label row", which was wrong about the drill page.
  - Adoption words are the drill page's own `LIFECYCLE_LABELS`
    (`app/coach/drills/page.tsx:52-64`: "Not adopted", "Operational in this
    gym", "Retired in this gym", "Withdrawn", ...), from the same
    `listReferenceLifecycles` read the drill page's list uses.
- Page words: title "Constraint Library"; intro "Every constraint written into a
  drill's scale levels, searchable in one place. Read-only: constraints are
  written on their drills."; search box "Search", placeholder "Constraint text or
  drill name…"; under the list "N drill levels have no constraint written."
  (shown whenever N > 0); empty "No constraints found" / "Constraints written
  into drill scale levels appear here; none is written yet." / with a search
  "Nothing matches this search."; error "Unable to load the constraint library.
  Constraints may exist that are not shown here." (the Cue Library's form); a
  button "Open the Drill Library".

## 3. Who reads and who writes

- **Reads:** coach and organization admin (`admin` legacy name) of the gym --
  exactly the roles the drill pages show the full current library to (above).
  Route gate: `requirePrincipal`, then `requireRole(principal,
  [...COACHING_CONTENT_READER_ROLES])` (the shared gate, unchanged), then
  `requireRole(principal, ['coach', 'organization_admin'])` (the drill-library
  route's own `isAuthor` set). Page: RoleSessionGate `['coach','admin']`, as
  `/coach/drills` and `/coach/cue-library`. Board, athlete, parent, volunteer,
  staff and platform_owner get 403 and see nothing new.
- **Writes:** none. No edit control on the page; constraints are edited on the
  drill (`DrillEditForm`), unchanged.
- **What a reader sees:** only rows of their own organization (the query takes
  `principal.organizationId` and nothing else), and only the CURRENT version of
  each drill (`active and superseded_at is null`) -- the same set
  `listDrillLibrary` (`drillLibraryV3.ts:344-404`) and `listCueLibrary` show a
  coach. A drill not adopted is shown, as the drill page shows it to a coach,
  with "Not adopted". An older version a gym still runs appears through its
  current version, as on the drill page.

**QUESTION FOR Jason** (posted in the PR): should staff, volunteer and the
platform owner also read the Constraint Library? Built as A unless answered.

## 4. What I will build (one PR)

1. `apps/web/src/server/pilot/constraintLibrary.ts` (new): one organization-
   filtered read of current versions' scale levels joined to their drill; a pure
   `groupConstraints` (trim + letter case, blank counted, never merged
   otherwise); one batch read of the listed versions' label rows from
   `pilot.content_record_labels` (same table and failure rule as
   `readDrillFieldLabels`, `drillLibraryV3.ts:551-570`), each level's state
   through the exported `drillFieldDrafts`. Reuses `listReferenceLifecycles`.
2. `apps/web/app/api/pilot/coach/constraint-library/route.ts` (new): GET only,
   the gate in section 3, no query parameters (search runs on the page).
3. `apps/web/app/coach/constraint-library/page.tsx` (new): the list and search
   above, design-system classes as the Cue Library page, links at the 55px tap
   floor.
4. `LIFECYCLE_LABELS` moves from `app/coach/drills/page.tsx` to
   `src/lib/drillPresentation.ts` and is imported by both (same words, no
   change on the drill page).
5. Registration: one `apiRouteInventory.json` entry; a `buildingMap.ts` card
   after the Cue Library's (room floor, roles coach, admin) and the path in
   `roomPlaces.ts`'s `drill-cabinet` list; the pg suite's line in
   `apps/web/package.json` and, if the classifier asks, `PG_SUITE_DEPENDENCIES`
   in `scripts/ci-classify-paths.mjs`.
6. Module 060: Status MAPPED, Code and Tests rows naming the files above,
   Status note naming the later steps (section 6).

## 5. File allowlist, test, size

| File | Kind | Lines (est.) |
|---|---|---|
| `apps/web/src/server/pilot/constraintLibrary.ts` | new | 140 |
| `apps/web/app/api/pilot/coach/constraint-library/route.ts` | new | 40 |
| `apps/web/app/coach/constraint-library/page.tsx` | new | 170 |
| `apps/web/src/lib/drillPresentation.ts` | +LIFECYCLE_LABELS | 15 |
| `apps/web/app/coach/drills/page.tsx` | −LIFECYCLE_LABELS, +import | 15 |
| `apps/web/src/server/pilot/apiRouteInventory.json` | shared registration | 30 |
| `apps/web/components/buildingMap.ts`, `apps/web/components/roomPlaces.ts` | shared add-a-line (nav) | 5 |
| `apps/web/package.json`, `scripts/ci-classify-paths.mjs` | shared registration (pg suite) | 3 |
| `docs/capabilities/modules/060-constraint-library-engine.md` | status rows | 8 |
| `docs/current/CONSTR1_PLAN.md` | this plan | — |
| tests: `apps/web/src/server/pilot/constraintLibrary.test.ts`, `apps/web/src/server/pilot/constraintLibrary.pg.test.ts`, `apps/web/app/api/pilot/coach/constraint-library/route.test.ts`, `apps/web/app/coach/constraint-library/page.test.tsx`, and any existing nav test that lists the drill-cabinet doors | tests | — |

About 425 changed lines outside tests, about 395 without the registration
lines. One PR; no split.

**The named pass/fail test:**
`apps/web/app/api/pilot/coach/constraint-library/route.test.ts`, run with
`npx jest app/api/pilot/coach/constraint-library/route.test.ts` from `apps/web`.
It passes only if coach, organization_admin and admin get 200 and board,
athlete, parent, volunteer, staff and platform_owner get 403 before any read;
the reader is called with the principal's organization and no other; and the
grouping joins "Hands up " with "hands up" and keeps "Hands high" apart. The pg
suite (CI `pg` job; this container has no Postgres) proves on a real database
that another organization's drill, a superseded version and an inactive version
never appear.

**Route:** `GET /api/pilot/coach/constraint-library` (coach, organization_admin,
admin). **Page:** `/coach/constraint-library` (coach, admin). **Migration:**
none; no new table (the view is a read over existing rows, as the Cue Library
is).

## 6. Later steps (module 060, not in this lane)

Named so they are not mistaken for built: constraints as their own records (a
library entity with ids), grouping by kind or category, linking a constraint to
skills or to athletes' work, a coach writing or reusing a constraint from the
library into a drill, filters beyond text search, and including the Setup-field
constraints of Q-79. Each would need its own plan and, for categories, Jason's
words for them.

## 7. Files other open PRs hold

Read over REST at plan time: #2520, #2519, #2518, #2479, #2408, #2364. None
touches a file above except shared add-a-line files: BARRIER-1 (#2518) plans
lines in `buildingMap.ts` and `roomPlaces.ts`. Before READY this lane merges
origin/main in and keeps both sides.
