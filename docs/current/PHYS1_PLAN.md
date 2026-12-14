# PHYS-1 plan: mobility tests and the left/right difference (CAP-D-019, CAP-D-020)

Lane PHYS-1, started by App Overwatch 2026-12-07 under Jason's finish plan ("Q1 A, Q2 A": M3 = coaching depth, physical first) and OD-2026-12-03-011 ("i want to get everything started that missing"). This file is the plan. OVERWATCH: GO 2026-12-07T14:40Z for PHYS-1a then PHYS-1b; Q1 = A.

Base: `origin/main` at `fb1772d1` (after #2486). Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading; UNVERIFIED = not checked.

**In one paragraph.** A coach records mobility test readings for one athlete on the existing Testing page (`/coach/assessments`): which test, the date, the side (left, right, or no side), the number and its unit, how it was measured (a fixed list), and a note. The readings go into the existing `pilot.assessments` table through the existing coach assessments route, with the same roles and gate; no migration, no new route. The gym's list of mobility tests is rows in the existing `pilot.assessment_protocols` table: six starter tests taken from the Long Road musculoskeletal screen that Jason signed off as catalog batch CRB-03 (D-OQ181), which a coach can add to and take tests off. PHYS-1b adds the left/right difference: for a test read on both sides on the same date, the coach sees both numbers and the difference, worded as information to look into, never a verdict. Deterministic, no AI, no score, no warning, no gate.

## 1. What exists today (re-checked on `fb1772d1`)

- **Per-athlete test results: `pilot.assessments`.** Columns `assessment_type`, `result jsonb`, and (from the assessment-protocols migration) `protocol_id`, `protocol_version`, `administration_kind`, `administered_on`, `assessor_role`, `conditions_note`. OBSERVED `infra/azure/pilot_slice_postgres.sql:336-347`, `infra/azure/pilot_slice_postgres_assessment_protocols_migration.sql:66-76`. Composite FK to `pilot.athletes` over `(organization_id, athlete_id)`, cascade (`pilot_slice_postgres.sql:346`).
- **Test definitions: `pilot.assessment_protocols`.** One row per test per gym (`protocol_id`, `protocol_version`, `name`, `measure_kind` incl. `physical_test`, `quality_measured`, `protocol_summary`, `equipment_needed`, `source_ref`, `active`); an active name is unique per gym (`pilot_assessment_protocols_one_active_name`). OBSERVED `pilot_slice_postgres_assessment_protocols_migration.sql:30-62`.
- **The writer and reader already built on these: jumps, 20-m shuttle and skill ratings.** `src/server/pilot/assessmentResults.ts` creates the gym's own protocol rows on first write (`ensurePpbfAssessmentProtocols`, `:132-167`, insert-if-missing, never updates), writes readings (`recordJumpResult`, `:224-263`) and reads one athlete's history (`listAthleteAssessmentHistory`, `:398-418`). Route `app/api/pilot/coach/assessments/route.ts`: `requireRole(['coach','organization_admin','admin'])` (`:33`, `:55`, `:74`) then `assertActorCanAccessAthlete` (`:57`, `:79`); the gym is the session's, never a parameter. Page `app/coach/assessments/page.tsx` (`allowedRoles={['coach','admin']}`, `:317`), a gym-floor page under `KioskSurface` (`layout.tsx`).
- **The mobility tests already in the gym's catalog (data, not yet recorded anywhere).** The assessment catalog seed holds the Long Road "Musculoskeletal screen" group, rows PP-T03 to PP-T15, source LR-026, decision D-OQ181. OBSERVED `seed-data/assessment-catalog/seed_assessment_protocols.csv:4-16`; D-OQ181 in `docs/backbone/DECISION_REGISTER.json`: "Jason, card CRB-03 ... option (A) batch CRB-03 signed off as drafted ... sections LR-026, LR-027, LR-028". Each row's `protocol_summary` has three parts: name, how it is done, and a cut-off ("<30°, or marked asymmetry"). No writer or reader for these rows exists: `grep PP-T0` over `app/`, `src/`, `components/` finds only the import specs (OBSERVED). Whether the content import has loaded them into any database is UNVERIFIED (I never touch a database).
- **No sided measure is stored anywhere today.** `grep -i "'left'|'right'|laterality|_side|lead_arm|rear_arm"` over `infra/azure/*.sql` finds only video-annotation columns (`calibration_annotations` `physical_hand`, `calibration_body_points` `lead_side`): punch labels on film, not measures of the athlete's body. Check-in measures, athlete physicals, injuries (`body_area`, no side) and assessments results carry no side (OBSERVED, the migrations named). So PHYS-1b reads the sided mobility readings PHYS-1a records, and nothing else.
- **Who already reads `pilot.assessments` (the readers this lane adds to, with no new one).**
  - Staff on the coach assessments route above (the jump/shuttle/rating protocols only; `assessmentResults.ts:398-418` filters by protocol id).
  - The athlete-record route `app/api/pilot/intake/domain-get/route.ts`: `requireRole(['organization_admin','coach','athlete','parent'])` (`:29`), `assertActorCanAccessAthlete` (`:37`), then every `pilot.assessments` row of the athlete (`:110-113`) through the column allowlist `assessmentColumnsForReader` (`src/server/pilot/intake.ts:1442-1519`): the athlete and a linked guardian get `result`, dates, protocol id and `assessor_role`; `conditions_note` and staff account ids stay staff-only. Same shape in the intake-case read (`intake.ts:2184-2215`).
  - Staff-only counts and links: `blockReview.ts:347-355` (assessments in a block's window), `interventionEvidence.ts:124`, `data-collection-requests/route.ts:196`.
  - Not read by the public wall (`wallDisplayDb.ts:33`, `wallOfNamesDb.ts:20`); listed as a private table in `privacyTiers.ts:750`.
- **Missing (CONFIRM-XW, `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:39-40`):** no mobility or range-of-motion recording, and no left/right measure or reading.
- **Earlier proposals, read and not followed where they conflict.** `docs/capabilities/proposals/engine-unlock/031-…md` and `032-…md` (2026-08) said a ROM protocol "does not exist" and needed an owner/medical decision on the test list. That was before the catalog: D-OQ181 is Jason's sign-off of exactly such a list. Their "no composite index, no percentile, no cross-athlete comparison" rules are kept.

## 2. The starter test list, and its source

**Source.** Long Road section LR-026 (musculoskeletal screen), as catalog rows PP-T03 to PP-T08, signed off by Jason as batch CRB-03 (D-OQ181, 2026-11-08). These six are the joint-range rows of that screen; LR-026's own text ties them to boxing ("restricts pivoting and punch rotation", PP-T04; a stiff upper back "forces the shoulder to compensate", PP-T06).

| Starter id (new row per gym) | Name shown | How it is done (the catalog's words, verbatim) | Usual unit | Sides | From |
|---|---|---|---|---|---|
| `ppbf-mobility-knee-to-wall` | Knee-to-wall (ankle) | Foot perpendicular to wall, knee drives to wall keeping heel down. Measure toe-to-wall distance at the point the heel lifts | cm | left and right | PP-T03 |
| `ppbf-mobility-hip-ir` | Hip internal rotation (lying face down) | Prone, knee at 90°, rotate lower leg outward | degrees | left and right | PP-T04 |
| `ppbf-mobility-hip-er` | Hip external rotation (lying face down) | Prone, knee at 90°, rotate lower leg inward | degrees | left and right | PP-T05 |
| `ppbf-mobility-trunk-rotation` | Seated trunk rotation | Seated on a bench, hips locked, rotate with a dowel across the chest | degrees | left and right (each way) | PP-T06 |
| `ppbf-mobility-shoulder-ir` | Shoulder internal rotation (lying on back) | Supine, arm abducted 90°, elbow 90°, rotate hand toward floor | degrees | left and right | PP-T07 |
| `ppbf-mobility-shoulder-er` | Shoulder external rotation (lying on back) | Same position, rotate hand overhead | degrees | left and right | PP-T08 |

- **Left out of the starter list, on purpose.** The catalog's third column, the cut-offs ("<9–10 cm, or >1.5 cm side-to-side difference", "<60°, or >10° side-to-side difference"): the brief rules out anything that calls a reading or a difference good or bad, so no cut-off is stored on these rows or shown. PP-T09 (overhead position) is a yes/no observation, not a number; PP-T10 to PP-T15 are control, strength and endurance tests, not mobility. A coach can add any of them as their own test.
- **Names differ from the catalog's** because an active name is unique per gym (`one_active_name`), and the catalog rows may be loaded in the same gym. My wording; the "How it is done" text is the catalog's verbatim. Each starter row records its source: `source_ref` = the catalog id (PP-T03 …), the column's documented use ("e.g. 'A5-T01'", migration `:37`).
- **Not FMS.** OD-2026-10-17-026 item 4 keeps "movement screens (FMS)" in app scope, queued, not built. These are single joint-range readings with no screen score, not FMS. (INFERRED reading; flagged so Overwatch can say otherwise.)

**Kept as data a coach can change.** The six are created as `pilot.assessment_protocols` rows for the gym the first time a coach saves anything mobility (insert-if-missing, the jump pattern; never updated afterwards). From then on the list is the gym's rows:
- **Add a test:** name, how it is done, equipment (optional). New row `ppbf-mobility-c-<random>`, `measure_kind = 'physical_test'`, `source_ref = 'coach-added'`.
- **Take a test off the list / Put it back:** sets `active` false / true on that gym's mobility row only. Readings already recorded stay in the athlete's history, marked "test taken off the list".
- No edit of a test's wording in place (a changed test would make older readings mean something else). To change one: take it off, add the new one. Retired starters are never re-created (the insert skips an existing id).
- Mobility rows are told apart by `protocol_id` prefix `ppbf-mobility-`; nothing else in the app reads that prefix. An import of the assessment catalog lists rows it does not hold as "absent; left alone" (`contentImport/plan.ts:33`), as it already does for the jump rows (INFERRED from the code, not run).

## 3. What I will build (after GO), two PRs in order

**PHYS-1a: mobility tests recorded and read.**
- `src/server/pilot/mobilityTests.ts` (new):
  - `MOBILITY_STARTER_TESTS` (the table above, as data), `ensureMobilityStarterTests(orgId)`.
  - `listMobilityTests(orgId)`: the gym's mobility rows (active and taken off), plus any starter not yet saved, so the coach sees the list before the first save. Read-only.
  - `addMobilityTest`, `setMobilityTestActive` (bound to the caller's gym and the `ppbf-mobility-` prefix; a name already active answers 409 "A test with this name is already on the list").
  - `recordMobilityReadings(writer, { athleteId, protocolId, administeredOn, method, unit, readings: [{ side, value }], note })`: one save writes one or two rows (left and right, or one with no side) in ONE statement into `pilot.assessments` (`assessment_type 'physical_test'`, `administration_kind 'ad_hoc'`, `assessor_role` = the writer's role, `conditions_note` = the note). `result` = `{ value, unit, side, method }`. Checks: the test is an active mobility row of this gym; side is `left`, `right` or `none`, each at most once, and `none` alone; unit is `deg` or `cm`; value is a number with typing-slip bounds only (deg 0–180, cm 0–60; refuses a typo, not a person; no norm); method is one of a fixed list (`goniometer`, `phone_angle_app`, `tape_measure`, `by_eye`, `other`); date as the jump test (not in the future, real date); note up to 500 characters; live athlete in this gym (the jump module's check).
  - `listMobilityReadings(orgId, athleteId)`: that one athlete's mobility rows, newest first, capped like the jump history with a `truncated` flag.
  - Why `method` is a fixed list, not free text: `result` reaches the athlete and guardian through the intake read; free text typed by staff is kept staff-only there (`intake.ts:1458-1462`), so the free text goes in the note (`conditions_note`, staff-only) and `result` holds only the fixed choices.
- `app/api/pilot/coach/assessments/route.ts` (existing): GET adds `mobility_tests` and `mobility_readings` for the one athlete; POST adds `kind: 'mobility_readings' | 'mobility_test_add' | 'mobility_test_active'`. Same `requireRole` line, same `assertActorCanAccessAthlete`, same session gym. The existing jump/rating paths are untouched. `src/server/pilot/apiRouteInventory.json`: the two entries' `notes` text updated (registration file).
- `components/MobilityTestsPanel.tsx` (new), mounted on `app/coach/assessments/page.tsx` under the skill ratings (one import, one element, keyed by athlete):
  - "Mobility tests for <athlete>": pick a test (its "how it is done" shown), date, how measured, unit, Left / Right boxes (or one "No side" box), note; Save.
  - "Mobility readings": per test, newest first: date, side, number and unit, how measured, recorded by (role), note.
  - "The gym's mobility tests": the list with Add, Take off the list, Put it back.
  - No disclaimer line (OVERWATCH GO, 2026-12-07: the planned "It is not a measure of boxing." line is dropped under the L1 rule; "Test performance is not automatically sport performance" is met by nothing feeding a reading into any boxing score). No totals, averages, ranking, other athletes, norms, colours for good/bad, or `--locked`. A failed read says "Mobility readings unavailable", never "none". Floor minimums kept (55px tap, 19.1px text, design-system classes).
- `package.json`: one `test:migrations:mobility-tests` line (registration file; `pgTestCoverage.test.ts` requires it).

**PHYS-1b: the left/right difference.**
- `src/lib/mobilityDifference.ts` (new, pure, no I/O, client-safe): from one athlete's mobility readings, for each test and date, take the latest-saved left and latest-saved right reading; if both exist in the same unit: left value, right value, difference (absolute, in that unit, one decimal), and which side reads more. Different units on one date: "Not compared: different units". Only one side: no difference shown. No percentage, no threshold, no score, no ordering by size.
- `components/MobilityTestsPanel.tsx`: a "Left and right" block per sided test, one line per date ("12 Dec: left 38°, right 32°; left reads 6° more"), so the coach sees it over time. Fixed wording under it: "A difference between sides is information to look into, not a verdict. Some difference can be normal or useful: a boxer's lead and rear side do different work." (owner requirements "Asymmetry is information to investigate", "Some asymmetry may be normal or useful"). Same neutral styling as every other line; nothing highlighted, nothing stops or changes training.
- Existing sided measures: none stored (section 1), so nothing else is read. If a later lane stores one, it can feed the same pure function.

**Not built, and why.**
- **A cut-off, flag, colour, score or "needs work" label** for a reading or a difference: the brief rules them out.
- **Anything that stops, gates or changes training**, a warning or a notification: the brief and the L1 rule.
- **Correcting or deleting a saved reading:** the jump test has no correction path either; a mistyped reading stays and a note can say so. Named so Overwatch can ask for it as a follow-up.
- **Charts:** dated lists show change over time without extra code. A chart can follow.
- **A medical hold shown beside readings:** nothing here diagnoses or clears; holds keep their own surfaces.
- **The athlete's or guardian's own screen for mobility:** no new reader and no new screen (below).
- **Changing the module stubs `docs/capabilities/modules/031-…md`, `032-…md`:** left to Overwatch at merge.

## 4. Who can read and write what

| Route | Method | Roles admitted | Gate | Reads | Writes |
|---|---|---|---|---|---|
| `/api/pilot/coach/assessments` (existing, unchanged gate) | GET | `coach`, `organization_admin`, `admin` | `requirePrincipal` + `requireRole` (`:33`) + `assertActorCanAccessAthlete` | `pilot.assessment_protocols` (this gym's mobility rows), `pilot.assessments` (this athlete's mobility rows) | nothing |
| same | POST, new kinds | same | same, plus the test re-read in the session's gym with the `ppbf-mobility-` prefix | the same | `pilot.assessments` (readings); `pilot.assessment_protocols` (this gym's `ppbf-mobility-` rows only: insert, and `active` on/off) |

- **No new reader of athlete physical data.** The staff who can open an athlete's record on this route today read the new readings here. The athlete and a linked guardian already receive every `pilot.assessments` row of that athlete through the athlete-record route (`intake/domain-get`, section 1), so they will see a mobility reading's `result` (value, unit, side, method), date and recorder role there, exactly as they see a jump today; the note stays staff-only by the existing allowlist. No board, platform-owner, public or wall read reaches them (`access.ts:385-391`, `wallDisplayDb.ts:33`). See Q1.
- **Test names stay staff-only.** The family's athlete-record read carries `protocol_id` (for a coach-added test an opaque `ppbf-mobility-c-…`), never the test's name, "how it is done" or equipment, which a coach types. Nothing in PHYS-1a or 1b joins a test name into a family response; the panel is on the staff page only.
- **A mobility test cannot take a name the gym's other protocols need** (review finding, fixed in 1a-1): the one-active-name index covers every protocol of the gym, so the jump, shuttle and skill-rating names are refused for a mobility test, and a name any other protocol holds is refused as "already in use in this gym".
- **A coach changing the gym's test list** is new: today a coach's save inserts the gym's jump rows, but nobody but the content import changes an assessment protocol. It is limited to rows with the `ppbf-mobility-` prefix in the session's gym, by the roles that already use this route. It rests on the brief ("kept as data a coach can change") and the precedent that coaches edit library content in the app (OD-2026-11-19-005).
- **Across gyms.** The gym comes from the session, never the body; every statement is bound to it; `pilot.assessments` FKs are composite over `(organization_id, …)`, so a reading cannot name another gym's test or child.
- **Minors.** No new reader, no warning, gate or disclaimer (L1 rule). No AI anywhere in this lane; nothing is called a diagnosis.
- No role, gate or permission line changes; `requireRole` arrays and the page's `allowedRoles` stay as they are.

## 5. File allowlist

PHYS-1a:
- `apps/web/src/server/pilot/mobilityTests.ts` (new)
- `apps/web/src/server/pilot/mobilityTests.pg.test.ts` (new, test)
- `apps/web/app/api/pilot/coach/assessments/route.ts`
- `apps/web/app/api/pilot/coach/assessments/route.test.ts` (test)
- `apps/web/components/MobilityTestsPanel.tsx` (new)
- `apps/web/components/MobilityTestsPanel.test.tsx` (new, test)
- `apps/web/app/coach/assessments/page.tsx` (mount only)
- `apps/web/app/coach/assessments/page.test.tsx` (test, only if the mount needs its fetch mock widened)
- `apps/web/src/server/pilot/apiRouteInventory.json` (the two entries' notes; registration file)
- `apps/web/package.json` (one `test:migrations:` line; registration file)
- `docs/current/PHYS1_PLAN.md` (this file)

PHYS-1b:
- `apps/web/src/lib/mobilityDifference.ts` (new)
- `apps/web/src/lib/mobilityDifference.test.ts` (new, test)
- `apps/web/components/MobilityTestsPanel.tsx`
- `apps/web/components/MobilityTestsPanel.test.tsx` (test)

No file held by GOAL-1 (`goalLinks.ts`, `app/api/pilot/coach/goal-overlap`, the goal-overlap panel in `components/CoachWorkspace.tsx`), PMD-1 (#2479) or SKILL-1. Open PRs #2479, #2408, #2364 (read over REST 2026-12-07) touch one plan/research file each, none on these lists. `scripts/ci-classify-paths.mjs` is not expected: `src/server/pilot/` is already a pg-suite prefix (as GOAL-1a found); `ciClassifierScopeContract.test.ts` will say if not.

## 6. Named tests, size, migration, route

- **PHYS-1a pass/fail test:** `apps/web/src/server/pilot/mobilityTests.pg.test.ts` (embedded PostgreSQL, real migration SQL): the six starters are created once and never overwritten or revived after "take off"; a coach adds, takes off and puts back a test; a duplicate active name is refused; a left+right save writes two rows in one statement and a bad one writes none; side, unit, bound, method and date checks; a test of another gym or a non-mobility protocol is refused; the history is one athlete's own (another athlete, another gym, a soft-deleted athlete never appear). Route roles in `route.test.ts` (athlete, parent, board, platform owner refused; the gate called before any write). Mutants of the gym binding, prefix check and athlete scoping will be shown RED.
- **PHYS-1b pass/fail test:** `apps/web/src/lib/mobilityDifference.test.ts`: pairing by test, date and unit; latest-saved per side; one side only gives no difference; different units not compared; no percentage or label in the output.
- **Size (estimate, outside tests):** PHYS-1a about 400 (module ~180, route ~40, panel ~170, mount and registrations ~10). If the build comes out above 420, I stop before pushing and ask to split it into 1a-1 (module and route) and 1a-2 (panel). PHYS-1b about 120.
- **Migration:** none. **New route:** none. **New role or gate:** none.

## 7. Question

**QUESTION FOR App Overwatch: Q1. Store mobility readings in `pilot.assessments`, where the athlete and a linked guardian already see test results?**
- **A (recommended):** yes. The readings sit beside the jump and shuttle results; the athlete and linked guardian see the reading (not the staff note) through the athlete-record route, exactly as they see a jump today. No migration; no new reader (the brief's rule: "beyond what the athlete-record routes already admit").
- **B:** staff-only, like standing height (OD-2026-10-17-026 (b), kept in its own table "only a staff read can reach"). Needs a new table and migration, and adds about 150 lines to PHYS-1a, which then splits.

Plain English: if a coach writes down a child's hip mobility, can the child and their parent see that number in the app the way they can see a jump result? A says yes, the same way; B says only staff.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched mobility, asymmetry, physical test, test results, jump test: OD-2026-10-04-007, -020 and OD-2026-10-17-026 rule which tests, not who reads results), `docs/research/` (no mobility file), `docs/content-review/w4-sizing/W4_SIZING.md` (one drill-name mention), this lane's brief, this PR's comments (none yet).
