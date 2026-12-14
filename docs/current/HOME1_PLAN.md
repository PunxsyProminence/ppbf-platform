# HOME-1 plan: parent-safe exercise library (CAP-L-014)

Lane HOME-1, started by App Overwatch 2026-12-07 under Jason's finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing"). Planned before any build; Overwatch gave "OVERWATCH: GO" on PR #2482 for HOME-1a, then HOME-1b stacked on it, and answered Q1 with A (section 8). HOME-1a is built in PR #2482.

Base: `origin/main` at `1537481c` (after #2478). Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading.

## 1. What exists today (re-checked on `1537481c`)

- **The route already serves parents.** `GET /api/pilot/drill-library` gates on `COACHING_CONTENT_READER_ROLES` (`app/api/pilot/drill-library/route.ts:53`), which includes `'parent'` (`src/server/pilot/coachingContentAccess.ts:99`). Anyone who is not coach or organization_admin (`route.ts:89`) gets the athlete projection (`route.ts:101-103`, `:135-144`): `listAthleteDrillLibrary(principal.organizationId)` (`src/server/pilot/drillLibraryV3.ts:1190-1229`), whose select list is the seven named columns of `ATHLETE_DRILL_FIELDS` (`:945-947`) plus cue text. This is D9 of OD-2026-10-08-008 ("Parents and the drill library: ... Athlete version (Recommended)"). OBSERVED.
- **Which drills the athlete projection shows:** reference drills this gym has adopted and still runs (`ATHLETE_PROMOTED_AND_LIVE`, `drillLibraryV3.ts:923-930`: a live row in `pilot.drills` whose `reference_drill_id` is this exact version). Gym-authored drills (`reference_drill_id` null) never reach it. OBSERVED.
- **The non-author list ignores every query parameter** today (`route.ts:135-144`, comment :136-141). OBSERVED.
- **No parent page calls the route.** Callers found by grep over `app/` and `components/` for `drill-library`: `app/coach/drills/page.tsx:581,949`, `app/coach/session-scripts/BlockDrillPicker.tsx`, `app/admin/content-import/page.tsx`. OBSERVED (grep; a dynamic URL would not be found).
- **The only parent library screen** is `ParentResources` in the Parent Hub's Resources tab (`components/ParentHub.tsx:2311-2323`), types guide/checklist/video/policy (`components/ParentResources.tsx:23`). OBSERVED.
- **No field means "safe at home".** `pilot.drill_library` columns (`infra/azure/pilot_slice_postgres_drill_library_v3_migration.sql:84-111`, plus `exit_condition`/`correction_path`): the nearest are `contact_level`, `requires_coach_authorization`, `equipment_needed`; none says home. `pilot.drills` columns (`pilot_slice_postgres_drills_migration.sql:90-99`, plus versioning and `reference_drill_id`) have no tag or flag. A grep over `apps/web/src`, `apps/web/app` and `infra/azure` for `home_safe|homeSafe|safe_at_home|at_home` found only test fixture names. So a new store is needed (section 3).
- **Where a gym's drill is edited today:** `PATCH /api/pilot/drills` (`app/api/pilot/drills/route.ts:236-320`), roles `DRILL_AUTHOR_ROLES = ['coach', 'organization_admin', 'admin']` (`:38`). The coach drill page calls it for Retire / Restore of an adopted reference drill (`app/coach/drills/page.tsx:1020-1070`), drawn in the reference detail panel (`page.tsx:329-358`). `PATCH /api/pilot/drill-library` edits the *library* drill and writes a new library version (`src/server/pilot/drillLibraryEdit.ts`, header), which the gym would then have to re-adopt (D1), so it is the wrong place for a gym's own choice.
- **The gym's drill is versioned.** Proposals, reinstate and "Update to newer version" (D1) each insert a new `pilot.drills` row in the same `lineage_id` (`src/server/pilot/drillVersioning.ts:490,674,896`; `drillLibraryV3.ts:661-664`), with explicit column lists. `lineage_id` is set on every row (trigger, `pilot_slice_postgres_drill_versioning_migration.sql:95-111`). OBSERVED.

Rulings checked (OWNER_DECISIONS.md, any wording: "home", "parent-safe", "exercise library", "at home", "home task", D9): D9 (parents read the athlete version) binds; OD-2026-10-06-025 ruling 2 (families never see a staff account id) is why the projection carries none; OD-2026-10-08-006 A-Q15 (Parent Hub tabs with no feed stay as roadmap) is untouched since no tab is added. Nothing rules on a home-safe mark. No conflict found.

## 2. What I will build (smallest version)

1. **A home-safe mark per gym drill.** A coach or organization admin of the gym marks one of the gym's adopted drills "Safe to do at home", or clears it, on the drill's existing panel on the coach drill page, beside Retire. A retired drill is off the families' list but keeps its mark (Q1 = A), so the control shows on it too and the mark can be cleared there. One yes/no per drill; nothing else is recorded with it.
2. **Parents read the marked drills, read only.** On the Parent Hub's Resources tab, a new section "Exercises to do at home" lists the gym's marked drills through `GET /api/pilot/drill-library?home_safe=1`, in the existing athlete projection: name, purpose, setup, execution, cues. Nothing is added to the projection.

The mark is information. It blocks, gates and warns nothing; a coach still decides on the floor (AGENT_KERNEL.md "Authority doctrine"). No new warning or disclaimer goes on the parent screen (CLOUD_LANE_RULES, Jason's L1 rule). There is no extra refusal for contact drills: whether a drill is safe at home is the coach's call (Overwatch, GO comment on #2482: "No extra refusal for contact drills.").

## 3. Storage: one new table, one migration

**Migration `drill-home-safe-marks`** (`infra/azure/pilot_slice_postgres_drill_home_safe_marks_migration.sql`, runner `scripts/pilot-apply-drill-home-safe-marks-migration.mjs`, script `pilot:apply-drill-home-safe-marks`). I never apply it.

`pilot.drill_home_safe_marks`:

| column | type | rule |
|---|---|---|
| `organization_id` | text not null | references `pilot.organizations` on delete cascade |
| `lineage_id` | text not null | the gym's drill lineage (`pilot.drills.lineage_id`) |
| `marked_at` | timestamptz not null default now() | |

Primary key `(organization_id, lineage_id)`. A row means "marked"; clearing deletes the row. No account id column (who marked it is in the audit event, below), no athlete data, no drop, no change to any existing table. Idempotent (`create table if not exists`), no `begin;`/`commit;` (the runner opens the transaction).

**Why keyed on the gym's drill lineage, not a column:** a column on `pilot.drills` would have to be copied by each of the three versioning inserts, and a column on `pilot.drill_library` would make the mark a new library version the gym must re-adopt. Keyed on `(organization_id, lineage_id)` the mark stays with the gym's drill through proposals, reinstate and "Update to newer version", and touches no versioning code. Overwatch chose this (Q1 = A, section 8).

## 4. Who can read and write what

| Who | Write the mark | Read marked drills (parent list) | Change |
|---|---|---|---|
| coach, organization_admin, admin (legacy name) of this gym | yes: `PATCH /api/pilot/drills` (existing roles, `route.ts:38`) | they read the coach shape; `home_safe=1` is ignored on the author branch; the author detail gains `home_safe` | new body field on an existing route; no role change |
| parent of this gym | no (403, existing gate) | yes, athlete projection, this gym only | new query parameter on an existing route; no role change |
| athlete, volunteer, staff, platform_owner | no (403, existing gate) | the same narrowing is available to them (it can only return a subset of what they already read today) | none |
| board | no | no (403, existing gate) | none |
| anyone, another gym's drill | 404, the write looks the drill up by `principal.organizationId` | never: every query takes `principal.organizationId` | none |

- **Write** (`PATCH /api/pilot/drills`, body `{ drill_id, home_safe: true | false }` and nothing else, refused 400 if mixed with other fields, as `reinstate` is, `route.ts:44,246-248`). The server reads the drill by `(principal.organizationId, drill_id)`; not found is 404. A gym-authored drill (`reference_drill_id` null) is refused 409 "Only a drill adopted from the library can be shown to families", because parents never read gym-authored drills and the mark would do nothing. Then insert-on-conflict-do-nothing or delete on `(organization_id, lineage_id)`. One audit event: `event_type 'update'`, `entity_type 'drill'`, details `{ home_safe }` (the shape this PATCH already writes, `route.ts:313-321`).
- **Coach read of the mark:** `GET /api/pilot/drill-library?drill_id=` author branch gains one key, `home_safe: boolean | null` (null when the gym runs no version of it), beside `lifecycle` (`route.ts:127-132`). Authors only.
- **Parent read:** the non-author list honours one parameter, `home_safe=1`: `listAthleteDrillLibrary(orgId, { homeSafeOnly: true })` adds one more EXISTS term: the live `pilot.drills` row that pins this version (`od.active`, same org) has a mark row on `(od.organization_id, od.lineage_id)`. The same term goes on the cue query. The select list, the projection functions and `AthleteDrillSummary` are unchanged. Without the parameter the list is exactly today's (D9 unchanged).

## 5. PR split, allowlist and size

Two build PRs, in order; HOME-1b is stacked on HOME-1a. Sizes are estimates of changed lines outside tests.

| PR | What | Files (allowlist) | Size | Migration |
|---|---|---|---|---|
| HOME-1a | Table, runner, server write, coach toggle | new `infra/azure/pilot_slice_postgres_drill_home_safe_marks_migration.sql`; new `scripts/pilot-apply-drill-home-safe-marks-migration.mjs`; new `src/server/pilot/drillHomeSafeMarks.ts`; `app/api/pilot/drills/route.ts`; `app/api/pilot/drill-library/route.ts` (author detail key); `app/coach/drills/page.tsx`; registration: `package.json`, `.github/workflows/apply-migrations.yml`, `src/server/pilot/migrationDispatchCoverage.test.ts`, `src/server/pilot/apiRouteInventory.json` (only if its convention test asks), `scripts/ci-classify-paths.mjs` (only if CI needs it; `src/server/pilot/` already routes to the pg suites, `scripts/ci-classify-paths.mjs:146-149`). Tests: new `src/server/pilot/drillHomeSafeMarks.pg.test.ts`; `app/api/pilot/drills/route.test.ts`; `app/api/pilot/drill-library/route.test.ts`; `app/coach/drills/page.test.tsx` | ~260 | `drill-home-safe-marks` |
| HOME-1b | Parent read and the Parent Hub section | `src/server/pilot/drillLibraryV3.ts`; `app/api/pilot/drill-library/route.ts`; new `components/ParentHomeExercises.tsx`; `components/ParentHub.tsx` (mount in the Resources tab). Tests: `drillHomeSafeMarks.pg.test.ts` (extended); `app/api/pilot/drill-library/route.test.ts`; new `components/ParentHomeExercises.test.tsx` | ~150 | none |

**The named pass/fail test:** `src/server/pilot/drillHomeSafeMarks.pg.test.ts`, run with `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runTestsByPath src/server/pilot/drillHomeSafeMarks.pg.test.ts --testTimeout=180000` (the form `package.json:154-156` uses for pg suites) on the repository's disposable embedded Postgres (full schema via `scripts/lib/full-schema.mjs`). It passes only if, on a real database: (1) a coach of gym A marks an adopted drill and gym A's parent list with `home_safe=1` returns it, with the athlete projection's keys only; (2) an unmarked adopted drill, a gym-authored drill and a retired drill are absent; (3) gym B's parent list does not return gym A's marked drill, and a gym B coach marking gym A's drill id gets not-found and writes no row; (4) the mark survives a new version of the gym's drill (reinstate); (5) clearing removes it. HOME-1a carries (3)-(5) on the write side and HOME-1b adds the parent read. I will watch it fail on a mutation (drop the organization term from the mark EXISTS) before calling it a guard.

Route tests (mocked) carry the role matrix: PATCH `home_safe` refused 403 for parent, athlete, volunteer, staff, board, platform_owner; 400 when mixed with other fields; 409 on a gym-authored drill.

**Collisions** (open PRs' file lists read over REST 2026-12-07: #2480, #2479, #2408, #2364): each touches only its own docs file. Their plans name later edits to `apiRouteInventory.json`, `package.json`, `apply-migrations.yml` and `migrationDispatchCoverage.test.ts` (registration files: I add my lines and keep both sides). FLOORCARD's plan cites `ParentHub.tsx:2280` as observed only, not as a file it changes. No other overlap.

## 6. CAN / CAN'T / NOT SURE

- Read code and open PRs: CAN (done above).
- Run unit and route tests: CAN. 2026-12-07, after `npm ci`: `npx jest --runInBand app/api/pilot/drill-library/route.test.ts` passed 72 of 72 on `1537481c`.
- Run a pg suite on embedded Postgres here: CAN. 2026-12-07: `src/server/pilot/drillExitCorrectionFields.pg.test.ts` passed 5 of 5 with `node --experimental-vm-modules` (plain `npx jest` fails it with "A dynamic import callback was invoked without --experimental-vm-modules").
- Apply the migration anywhere: CAN'T (not mine; Overwatch applies).
- See the parent screen rendered: CAN'T verify a look without a running signed-in page; I report component tests only.

## 7. Not built

Athlete-specific assignment, completion tracking, any athlete data, SHADOW (all out of scope). A drill detail view for parents (stop rules, scale levels) in the parent section: the route already serves it to parents (D9), but the smallest version is the list; a later lane can add an "Open" view. No new tab (the section goes in Resources).

## 8. Questions

**ANSWERED (Overwatch, GO comment on #2482: "A, it stays.").** The question as asked:

**QUESTION FOR App Overwatch: does a drill's home-safe mark stay when the gym moves to a newer version of that drill?**
- **A (recommended): it stays.** The mark belongs to the gym's drill (its lineage), so "Update to newer version", an adopted change proposal and a reinstate keep it. A coach clears it with one click if the new version is not safe at home.
- **B: a new version clears it.** The mark belongs to one exact version; after any new version a coach marks it again. (Built as a column copied by none of the versioning inserts, or keyed on the pinned reference id.)

*In plain English:* when a drill is updated, should it stay on the parents' home list until a coach takes it off (A), or drop off until a coach puts it back (B)? B is more cautious; A is less work for coaches and is what the drill's other gym settings do.

Checked, not answered in: OWNER_DECISIONS.md (searched "home", "parent-safe", "exercise library", "at home", "home task", D9 of OD-2026-10-08-008, D1 "Update in place"), docs/research/ (grep "parent-safe"), docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md row CAP-L-014, docs/capabilities/modules/193-parent-safe-exercise-library.md (stub), this brief, this PR's comments (none yet).
