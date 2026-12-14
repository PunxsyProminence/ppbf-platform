# Missing-work measurement, 2026-12-03

**Status: COMPLETE as a read-only measurement.** Lane MISSING-MEASURE (admin@ cloud lane; Jason 2026-12-03 "b", started on "i want to get everything started that missing if you need research done on it send it to claude science and ask it wfor what yo need"). Nothing is built here, no database was touched, and no ruling is reversed.

Measured at `main` `eff240a243016fd091606d9698ff1bc3c04b322f` (2026-12-03). Evidence level: CODE_READ plus live GitHub (`gh api repos/PunxsyProminence/ppbf-platform/pulls/N`, `actions/workflows/.../runs`). `gh pr view` is refused in this environment, so each PR was read with the REST endpoint that `gh pr view` wraps. No production count was taken; where a row can only be settled by a production run, it says so and is not marked done.

Labels: OBSERVED (read in code or on GitHub today), INFERRED, UNVERIFIED. The sources are `docs/current/ACTIVE_WORK.md` (the "## Build list", "## BLOCKED" and "## Verification debt" sections, read as of the same SHA), `docs/current/OWNER_DECISIONS.md`, `docs/current/CALLERLESS_ROUTES_MEASUREMENT_2026-10-04.md` and the code.

## The headline

- Most Build-list rows that still say "PR open", "Not built" or "draft PR" are stale. Their PRs are merged (each PR was read live, see the tables). Most of the BLOCKED questions have been answered since they were written (D1 to D24, OD-2026-10-08-008 and -009).
- What is truly not built is a short list (part (a), "NOT BUILT" and "PARTLY" tables): the `gold` importer, the Teach Shadow count of refused clips, AS10-4, the rest of AS-8, the SAVEFAIL-P3 and BB2-FU PRs still to come, the Stripe checkout slice, the transfer-claims loader, the grappling exposure write path, Floor Card, and a small set of leftovers.
- **26 API routes have no page or component caller** and are not parked or deleted (part (b)). Every one of them is already listed in `apps/web/src/server/pilot/apiRouteInventory.json`, which `/admin/system` renders for the platform owner. So "admin or system view" is met for plumbing today as an inventory row. The 15 routes people actually use need a screen.
- Many rows are not code at all: they are production runs that only Jason can approve. They are in their own table so nobody builds them.

---

# Part (a): the build-list check

Rows whose state is DONE, Live, released, FIXED, or "Production release of ..." are not repeated. Rows are named by the first words of the Item cell. A row can sit in more than one table when it has two halves.

## A1. Stale "open / not built" rows that are now DONE (merged)

| Row | Verdict | Evidence |
|---|---|---|
| Carry `exit_condition` and `correction_path` (lane NW, "PR open, not merged") | **DONE** | PR #1976 NW-b, closed (merged, by title; the migration is on main). Migration file `infra/azure/pilot_slice_postgres_drill_exit_correction_fields_migration.sql`, registered in `apps/web/package.json` and `.github/workflows/apply-migrations.yml`; `apps/web/components/drills/DrillDetail.tsx` shows "Not written yet". Follow-on content PRs #2293 (R7-2) and #2295 (R7-3) drafted the fields. The seed load on staging and production was Overwatch's and is in the production-run table. |
| Lane SW (athlete sign-in switch, "draft PR") | **DONE** | #2013 SW-1 merged (`cdb69cff`). Code: `apps/web/src/server/pilot/athleteSignInSwitch.pg.test.ts`, `auth.ts` carries "has not activated their sign-in yet", `apps/web/app/admin/people/accountDeactivate.test.tsx`. |
| Rule 6/7 family load wording (lane R6-a, "PR open") | **DONE** | #1966 merged (`040001a8`). |
| Rule 6 rest/away mark, part 1 (R6-b1, "PR open", migration "NOT yet applied anywhere") | **DONE in code**; migration apply is a release step | #1974 merged (`56b93d8c`). `apps/web/src/server/pilot/restMarks.ts` and `apps/web/app/api/pilot/coach/rest-marks/route.ts` exist. INFERRED: production releases since 2026-11-19 pass the schema gate, so `athlete-rest-marks` is applied; UNVERIFIED, Overwatch to confirm from a read-only schema check. |
| Rule 6 rest/away mark, part 2 (R6-b2, "PR open") | **DONE** | #1978 merged (`4c109af2`). |
| Lane U3 (B4 End training, "#2006, open") | **DONE** | #2006 merged (`a940ea4a`). |
| Lane RS (readiness sweep, "#2008 (open)") | **DONE** (tests); loads are production runs | #2008 merged (`9ef38ecb`). One item still needs coach text (see A4). |
| Lane ED-UI (Edit button, AI-draft mark, Looks right) | **DONE** | #2007 `7c90b7f3`, #2022 `1769758b`, #2024 (PR3), #2027 `e38b0bad` (PR4) all merged. |
| Lane AS-10 AS10-1 #2032, AS10-2a #2047 ("Open") | **DONE** | Both merged (`8359d587`, `4f77642a`). AS10-4 is not built (A2). |
| Lane AS-9 AS9-1 #2033, AS9-2 #2053, AS9-7 #2049 ("Open") | **DONE** | All merged (`9c753212`, `279c679e`, `aa826c3c`). AS9-4 waited on #2055, merged (`40a51ba8`). |
| Lane AS-11 AS11-1b #2052, AS11-2b waits #2027 ("Open") | **DONE** | #2052 merged (`1f2c9d20`); #2027 merged, so the AS11-2b wait is over. |
| Lane DEP #2035 | **DONE**; one check missing | #2035 merged (`26d935ca`). The Playwright 1.65.1 bump has not been exercised by an e2e run on main (row's own words): verification debt. |
| Lane U2 (job bar, class screen, coach home) | **DONE** | #1983 `232c5a6d`, #1991 `d4df553c` merged; the lane's later PRs are named in the row as merged. |
| Lane BB2-FU: FU-1 #2380, FU-3 #2381 | **DONE** | Both merged (`0eb88680`, `eff240a2`). The rest is in A2. |
| Intake cases never get `primary_athlete_id` written ("Not built") | **DONE (row is stale)** | `apps/web/src/server/pilot/intake.ts:318-330` says `bindIntakeDocumentsToOwner` sets it at promotion and the backfill migration `pilot_slice_postgres_intake_case_primary_athlete_migration.sql` filled earlier rows. Merging PR not identified; the access change that reads it is described in the same comment. |
| Licensed excerpts: rights marker and loading ("Not built") | **BUILT (row is stale)**; classification and loads are production runs | `infra/azure/pilot_slice_postgres_source_rights_migration.sql`, `apps/web/src/server/pilot/libraryRightsApply.ts`, workflows `apply-library-rights.yml` (latest run 46772481821, success, 2026-12-01) and `load-licensed-excerpts.yml` (latest 46805160557 cancelled, 46804392243 success, 2026-12-02). Whether all 1,001 seed sources are classified in production is UNVERIFIED (no database read). |
| The quotes library, part 2 ("PARTLY BUILT") | **DONE (row is stale)** | `apps/web/components/Chalkboard.tsx:190` reads `/api/pilot/quotes?live=1`; `WallDisplay.tsx` takes `quotes`; PR #1548 (N2-01 PR 2b) and #1491 (D19 data) and #1512 (sayings match the approved list) merged. Still open: whether coaches may add quotes (A4). |
| "Received punch" event class ("Not built") | **DONE** | RP-1a to RP-6 (#2352 to #2362) merged, released in `ccfe06eb`. |
| Callerless routes and tables: measure each, then park or delete | **DONE** (measured) | The measurement file is COMPLETE. D20 ruled "OK (Recommended)". Part (b) re-measures it. `floor-plans` is gone from `app/api`. |
| Intake research-requirement and audit-name clean-ups (RR-1, RR-2) | **DONE** | Staging applied, production found 0 rows, per the rows. One sub-item "not ruled" is in A4. |

## A2. PARTLY and NOT BUILT (the work that is left)

| Row | Verdict | What is missing | Evidence |
|---|---|---|---|
| Wire `gold` to something | **PARTLY** | The `gold` importer. The agreement report is built (`/teach-shadow/agreement`). Adjudications still do not become reference data. | OBSERVED: no non-test file imports `apps/web/src/server/pilot/calibration/gold.ts` (only `calibrationGold.pg.test.ts` and `bodyPoints.test.ts`). The row's own ruling: the gold screen "waits and is revisited only once adjudicated clips exist (last production count on record: 0 adjudications, OD-2026-10-01-007)" (OD-2026-10-02-006). So this is held by ruling, not a build lane. |
| Count what the content screen REFUSES | **PARTLY** | A count of `blocked` verdicts beside the Teach Shadow coverage figures, with a reason breakdown from `scan_detail`. | OBSERVED: `apps/web/src/server/pilot/refusedTeamClips.ts` counts one set only (team clips, `scan_state = 'blocked'`, undecided) for the top bar and `/admin/video-review?filter=refused-team`. No count or breakdown appears on `app/teach-shadow/page.tsx`. Row says "Offered to Jason 2026-09-29 and 2026-09-30; not commissioned": **Jason's decision (part c, D1).** |
| Athlete-self paths that still read no deletion mark | **PARTLY** | `profileDb.ts` display-name read. | `onePercentClub.ts` `resolveActorDisplayName` now reads `deleted_at` (lines 138-158, OBSERVED). The `profileDb.ts:288-292` read named in the row has moved and was not re-located; UNVERIFIED. One small read job. |
| Events freeze: organization deletion order (#1165) | **UNVERIFIED** | Half (2): the trigger-order exposure on organization deletion. | Migration `pilot_slice_postgres_calibration_events_freeze_old_parent_migration.sql` comments (lines 27-29, 51) discuss the cascade and an organization check, but no test is named that closes (2). A read job decides; do not build until read. |
| Coach and family screen design fixes: "NOT BUILT" parts | **PARTLY** | P8 (Workout templates: length and difficulty are NOT NULL, OD-2026-11-17-001, so "not set" cannot render), empty table cells, the optional checklist caption, P7's optional and FUTURE parts. | Row's own text. P8 needs a migration or a ruling: **Jason's decision (part c, D6).** |
| Lane AS-10: AS10-4 | **NOT BUILT** | AS10-4 "is on a branch with no PR (HANDOVER on #2018)". | No branch matching `as10` exists on the remote (branch list read 2026-12-03). Approved plan: #2018 (Q5 A, Q6 A, Q7 A, Q15 A). |
| Lane AS-8 (athlete workspace) | **PARTLY** | AS8-1 (#2036 `44cd84ae`) is merged. Row U3 says "The rest of AS-8 is not started". | Plan PR #2020 closed unmerged, with its HANDOVER on the PR. Needs Jason's signed-in staging check of AS8-1. |
| Lane SAVEFAIL-P3 | **PARTLY** | PR-a #2378 is an open draft (injury record). PR-b (medical restriction record), PR-d (Start training) and PR-c (sparring segment, after BB2-FU FU-6) are not opened. P4 (a time limit) waits for a floor test. | #2378 `open, draft=true`. Rulings: OD-2026-11-19-009 row "Failed saves" (P1 to P6), OD-2026-12-03-008, Overwatch GO 2026-12-03 21:11Z (Q1 to Q3 A). |
| Lane BB2-FU | **PARTLY** | FU-6 + FU-7 #2382 is an open draft; FU-4 (issuer words) waits on SAVEFAIL-P3's restriction PR; SP-14 is held as FUTURE until a staff screen writes `pilot.activity_log` (OD-2026-12-03-008). Plan PR #2379 is an open draft. | #2379, #2382 `open, draft=true`. Rulings: #2309 Q3; OD-2026-12-02-005 item 1. |
| PUNCH-0 | **NOT BUILT (plan only)** | The plan PR is open; no code until Overwatch's GO. | #2364 `open, draft=true`. Ruling: OD-2026-12-02-016; footage rule OD-2026-12-03-007. Whether the build after the plan starts now "is not ruled". **Waits on Jason's review.** |
| Open plan PRs for work that has merged | **NOT A BUILD GAP; tidy-up** | #2350 (RPUNCH plan) and #2309 (BB-2 plan) are still open drafts, though RP-1a..RP-6 and BB2-9..BB2-13 shipped. #2150 (infra: research bridge probe Host header) is open. | Overwatch's to close or merge; not a lane. |
| Backbone list, item 6: DOC-041 scorecard and evaluation forms | **NOT MEASURED** | The row says "measure before building". | OBSERVED: `app/shadow/scout/page.tsx` and `app/coach/drills/page.tsx` mention scorecards; the assessment catalog loads (lane CAT). No form page for DOC-041 found by name. A read-only measurement lane is the next step. |
| Backbone list, item 6: W6-TRK follow-ups | **NOT BUILT (never measured)** | A stored start id for re-starting after a partial re-date; an `(organization_id, issue_id)` index; four TRK-6b choices; plan ids in `startableTracks.ts` against the live database. | Row text. The track code exists (`athleteTrackStart.ts`, `startableTracks.ts`). A measurement lane, then the choices go to Jason. |
| Floor Card / Individual Workspace | **NOT BUILT** | Everything. | Row: "Nothing built." Ruling: OD-2026-09-29-003 Q7 added it as an idea only. Its open questions (roles, data model, what unlocks) are Jason's. No `Individual Workspace` page exists in `apps/web/app`. |
| Lane AS-13b | **WAITS ON JASON** | CS-12a, CS-12b, CS-12f, CS-18e, CS-18f and CS-18i wait on Q-AS13-2 (video "Release" words), Q-AS13-3 ("Planned Features" panel) and the CS-18e "Member" confirmation. | Row text: "AS13-b (not started)". |

## A3. BLOCKED: build work that is still blocked

| Row | Verdict | Evidence |
|---|---|---|
| Stripe onboarding round-trip test + checkout slice | **NOT BUILT** (checkout), **WAITS ON JASON** | OBSERVED: `app/api/pilot/payments` holds only `accounts`, `connect/start`, `connect/callback`, `setup-status` and `webhook`; no checkout, receipt or mirror-writing route. The row's own condition: "CAP-012 flipping only after the slot's step-5 evidence and the owner's compliance sign-off". OD-2026-11-12-002 rules the adult $20 a month is a suggested donation, not a fee. No ruling approving the checkout slice was found in `OWNER_DECISIONS.md` (searched "checkout"). |
| `transfer_claims` seed | **NOT BUILT**, **WAITS ON JASON** | `apps/web/src/server/pilot/contentImport/cli.ts:244`: "A dataset the engine cannot load yet (transfer-claims) is refused by name". Row: "which route is not decided" (OD-2026-09-29-005 item 6 put transfer claims in scope). |
| Grappling exposure write path | **NOT BUILT**, **WAITS ON JASON** | `app/api/pilot/multidiscipline/route.ts` exports only `GET`. Row: "The owner specifies what a coach is prompted to enter." The medical gate for grappling is ruled (OD-2026-11-15-012); the prompt is not. |

## A4. WAITS ON JASON (quoted) and the open owner questions

| Row | Quote or source | Note |
|---|---|---|
| Quotes library, who may add | Row: "Open for Jason: whether coaches may add quotes too, or only the gym admin (built admin-only for now)". `app/api/pilot/quotes/route.ts:38-39`: `QUOTE_READ_ROLES = ['coach','organization_admin','admin']`, `QUOTE_WRITE_ROLES = ['organization_admin','admin']`. | Not answered in `OWNER_DECISIONS.md` (OD-2026-10-03-015 says "if you want"). |
| `GET /api/pilot/progression/assignments` sends `assigned_by_account_id` to athletes and guardians | "Left open by OD-2026-09-19-001 (W-D4B interpretation 4)" | Open: no ruling found. |
| Lane RS: Technique Hold Under Volume needs coach text | "Needs coach text: Technique Hold Under Volume (OD-2026-10-11-009 item 3)" | Blocks Intermediate Combinations, Random Practice. |
| Row "Redact the intake file names": the same text in `pilot.shadow_events` payloads, `shadow_authority_checks.metadata`, intake tables | "Not ruled" (row) | Needs a ruling and a production count. |
| Test pilot readiness, B7 real roster | OD-2026-12-02-007: Jason and the coaches enter people by hand. | Human work, no build. |
| Test pilot readiness, register F-184 | "Overwatch's reading is that the OD-2026-10-13-018 principle reaches it; not built" | A member's Library claim-gap question reaches coaches whole. Not built; needs a lane brief. |
| Issue #1862 (Research Archive wording approval, in-app filing in production) | Issue #1862 is open (OBSERVED 2026-12-03). | Jason's wording approval. |
| W4S: Q1.11, Q9.1, Q9.2 | Row: "still open for him" | Not recorded. |
| Plates: rings and bags (3 questions), plate-13 and plate-14 | OD-2026-10-08-009 D24: "Visual lane proposes, I approve (Recommended)". | Waits on a visual-lane proposal, then Jason. Plate-14 unchanged since #982 (`ef47c977`, 2026-09-28; commits for that path read). |
| `SHADOW_EVENT_MODEL.md` section 6 into a pointer | Row: "What the pointer points to is not recorded in this repository." | No ruling found. |
| Engine-unlock thresholds (D21) | OD-2026-10-08-009: "Not ruled here: thresholds inside the engine-unlock proposals (D21)". | Low priority per the Backbone list. |
| Ontology 0.4 and 0.5 coverage pooling (F7) | Follow-ups row: "pooling is Jason's to choose (not asked as a question)". | Not a build item. |

## A5. BLOCKED questions that are now ANSWERED (all but the open ones above)

The 42 rows under "Open owner questions" are mostly stale. Each is answered in `OWNER_DECISIONS.md`:

| Question (row) | Answered by |
|---|---|
| Athlete-safe projection of `/api/pilot/drill-library` for a guardian | D9 "Athlete version (Recommended)" (OD-2026-10-08-008) |
| Who may edit a session note | OD-2026-10-06-025: "only the writer can edit a session note; coaches and admins add a separate note" |
| Athlete reads coach's notes on their video | OD-2026-10-06-025 ("Video notes visible to athlete and parent") |
| Sparring page says a coach sees ordinary observations | D10 "No" |
| Check-out duration (Session Load) | Row itself: ANSWERED, OD-2026-10-06-024 Q4, OD-2026-10-08-007 |
| "Athlete Schedule" half of slice 8 | D13 "Their classes + booked sessions": built, the Schedule tab (`components/AthleteWorkspace.tsx:154, 654-680`) |
| "Expandable Floor cards" | D14 "Make them expand": built, #1549 (N5-03) |
| Final signed-in staging check before production | D12 "Only sensitive releases (Recommended)" |
| At least one coaching cue on a drill | OD-2026-10-06-026 Q10: technique drills need a cue; conditioning drills do not |
| The 114 REQUIRES FLOOR VALIDATION drafts | OD-2026-11-28-011 item 2: "2 but they can still use them and edit" |
| Blank equipment on the 5 source-manual drills | D8 "none needed"; OD-2026-11-19-004 "A: Not written yet" for the others |
| Adopt a change proposal on a retired lineage; retired older blocks newer | D3 "Refuse back-door; keep block" |
| Reinstate an earlier drill version | D2 "Allow earlier versions" |
| Adopt a newer reference version | D1 "B Update in place" |
| Meaning of `drill_library.source_ref` | D11 "Where the drill came from" |
| Account cleanup, `coach@` | D16 "Remove all test logins" (production run, in table A6) |
| The DONE modules with no screen | OD-2026-10-06-025 Q7 "Build all", re-scoped by OD-2026-10-08-013 (part b) |
| Missing 2026-08-22 owner documents | OD-2026-09-29-003 item 1 (from -002 item 9b): option **A**, check Jason's ChatGPT history; not declared lost |
| Leftover branches; the `wip/plate-library-edits` branch | OD-2026-09-29-002 "4 A" |
| Purge gaps | D15 "Build the removals"; built (#1281, #1391; `pilot-cleanup-deleted-data.mjs:1601-1634` deletes `video_sessions`) |
| Upload screen or repo CSVs | D4 "Upload screen wins" |
| Universal stop rule wording | D7, replaced by OD-2026-12-02-017 (one injury stop rule); built (#2365, #2366, #2368) |
| Source label for Jason's material | "PPBF owner-authored" label exists (row lane L2a, #1933) |
| Licensed excerpts: public or private | OD-2026-10-02-013 answer 2A (row) |
| Research placement | Row: answered 2026-10-02 |
| Punch-to-skill map | D17 "map OK; variations researched" (built, #2347) |
| Builder defaults; reference revisions in place | D5 "OK as built"; D6 "In place + history" |
| Quick Round model | D18 "Check, then move to luna": production run (A6) |
| `gymSayings.ts` against the approved list | D19 "Match my approved list": built (#1491, #1512) |
| Boxing quotes on chalkboard and TV | OD-2026-10-03-015 "Q3 B" (built, #1548) |
| Guardian-move option A; tablet speed 100 ms | OD-2026-10-03-014 Q4 A, Q2 A |
| Free-text step against a contact level | OD-2026-12-02-005 item 6; built #2351 (CL-Q30) |

## A6. PRODUCTION RUN ONLY (the workflow that does it; each only on Jason's word for that run)

| Row | Workflow or step | Evidence |
|---|---|---|
| One approval for migrate-and-deploy | `.github/workflows/release-one-approval.yml`, first release. #1060 merged (`4850cbfd`). | OBSERVED: `actions/workflows/372433119/runs` `total_count` 0: **never run**. Its one-click property depends on `staging` having no required reviewer (GitHub setting). |
| Library text that says stamp events exist | `repair-research-baseline.yml`, action `text`, mode apply | OBSERVED: newest run 42023269418 (2026-11-05) was `success` and its row says `MODE: dry-run`. Built 2026-11-05 (OD-2026-11-05-001). |
| Content import in use; the 119 drills; HW, RS, AS loads | `seed-reference-data.yml` as `ppbf@`, never `Admin@` (OD-2026-09-29-005 item 9) | Newest runs 47120981813 to 47122583577, 2026-12-03, success (the DRILLTEXT load). Per-row loads (home sessions, RS cue rows, `exit_condition` file) are Overwatch's after merge; not re-read here. |
| Research baseline repair: signed-in SHADOW question | Jason entering the credentials | Row: "Still owed: one signed-in SHADOW question in production". |
| The 119 reference drills held twice | CL-DRILL tool (#2339 merged, "report and delete") | Read-only report first, then delete, each on Jason's word (OD-2026-10-03-002 section 8). |
| Test logins | CL-D16 (#2335 merged: "gated cleanup of test logins (blocked on private-list question)") | D16 "Remove all test logins", list to Jason first. The private-list question is open. |
| Quick Round model move to luna | A production setting | D18; Container App secret; production value UNVERIFIED. |
| B5 public wall default gym | `PPBF_PILOT_DEFAULT_ORG_ID` production value | Row: "production value unread". |
| Next release migrations | staging then production: `calibration-body-points`, `calibration-body-point-rules`, `calibration-received-punch`; then `deploy-staging`, Jason's signed-in check, production, `deploy-production` | Row "Next release: received punch". Note `deploy-production` run 47209192652 (2026-12-03, success) postdates the row; whether these were applied is UNVERIFIED here. |
| BB-2 P14 screens, RP-4 marking screen | Jason's signed-in check (sensitive under D12) | Row. |
| Azure-hosted runners, PR-1 to PR-2b (#1 to #3 of 3) | Overwatch builds the image (`build-runner-image.yml`), runs `infra/gh-runner/resources.sh`, sets repository variable `PPBF_AZURE_DB_RUNNER` | Rows: "Nothing runs on it yet", "Nothing changes on merge: the variable is unset". Any firewall, network or credential change goes to Jason as a card first (OD-2026-11-17-006). |
| FT1 drills "not yet seen signed in"; Playwright e2e | A signed-in look; a main e2e run | Rows. |
| Next-release items on the Backbone list (D18, D16, B5, stamp text, wall) | As above | Backbone note 57, OD-2026-12-02-006 to -009. |
| Migrations for #2378/#2379 (`request_key`, issuer) | Applied only in a release on Jason's word | CLOUD_LANE_RULES; row text. |
| `qaReadModel` agreement page | A signed-in staging walk | Row: "not yet walked by a signed-in person on staging". |

## A7. Verification debt

- **54 module files** carry `ManualVerification | PENDING_SIGN_OFF` (OBSERVED 2026-12-03: `grep -rl "ManualVerification *| *PENDING_SIGN_OFF" docs/capabilities/modules` returns 54 of 201 files; the row says 54). Verdict: **WAITS ON JASON**; `docs/capabilities/SIGN_OFF_WALKTHROUGH.md` gives one way to try each. Jason 2026-12-02: "assume the staging walk throughs are done" (not signed off).
- Many merged lanes close with "Not checked on a screen" (ED-UI PR1, U1, SH-1 to SH-3, AS-5, AS-8, AS-9, AS-10, BT). These share one answer: a signed-in staging check of the sensitive ones (D12), human-only.
- Sparring failure contexts (T-001/T-002): migration applied (staging run 33269702024, production 33280673339, row's evidence); no work left.

---

# Part (b): screens for API-only features

Rulings: OD-2026-10-06-025 Q7 "Build all"; OD-2026-10-08-013: "it doesn't have to be necessarily at the user level if they dont interact with it but it would be nice to have a visual of everthing".

## B1. How the list was made

`find apps/web/app/api -name route.ts` gives **387** routes. For each, the path up to its first `[param]` was searched in every non-test file under `apps/web/app` (outside `app/api`), `apps/web/components` and the client side of `apps/web/src`. A static route matched only when the path was followed by something other than a path character; a dynamic route matched `path/`. That left 37. Reading each one removed 11 because the screens do call them by building the path from a constant:

- `coach/behaviour-windows/[windowId]`: `components/BehaviourSampleWindow.tsx:51` (`const WINDOWS = ...`).
- `email-alerts/me/address`: `components/EmailAlertSwitch.tsx:67-68` (`${ROUTE}/address`).
- `calibration/body-points/moments`, `/points`, `/stance`: `app/teach-shadow/annotation/page.tsx:1096, 1187-1347` (`bodyWrite('/moments', ...)`).
- `profile/card/photo`, `profile/card/coach-photo`: the server hands the path to the card as `portraitPath` (`src/server/pilot/profileIdentity.ts:404, 409`).

**Left out because `CALLERLESS_ROUTES_MEASUREMENT_2026-10-04.md` parked or deleted them** (and OD-2026-10-08-009 D20 "OK (Recommended)" kept that plan):

- **PARKED (still callerless today):** `admin/retraction-checks`, `shadow/library/capability-coverage` (GET reads), `shadow/library/search`, `shadow/research-bridge/session-export` (404 on production by design). The table `pilot.drill_version_outcomes` is parked too (not a route).
- **DELETED/OBSOLETE:** `floor-plans`. Its route no longer exists under `app/api` (OBSERVED).
- **Marked PLANNED UI in that file, and now have a caller (so they are not callerless):** `drills/proposals` and `proposals/review`, `drills/lineage`, `progression/gap-justification`.

`admin/local-findings`, `admin/citation-checks` and `admin/retraction-checks` are read, as data, by `/admin/system` through the same server functions (`app/admin/system/page.tsx:20-24`), not through the routes. Their write verbs have no screen.

**The 26 routes below.** "System view" means: already an inventory row on `/admin/system` (all 26 are in `apiRouteInventory.json`, OBSERVED), which the platform owner sees today. A "visual of everything" is met by that row unless Jason wants a status line.

## B2. Routes people use: each needs a screen

| Route | What it does | Who may call it | View proposal |
|---|---|---|---|
| `admin/accounts/microsoft-unbind` (POST) | CL-A19 recovery: clears one member's Microsoft binding so their next sign-in rebinds. | `requireMicrosoftAuthenticatedPrincipal`, `requireRole(['organization_admin'])` | `/admin/people` (Gym Office): a "Reset Microsoft sign-in" control beside Deactivate. Sign-in: Opus. |
| `admin/accounts/repair-auth-provider` (POST) | Remediation for a stranded guardian login. | Microsoft session, `['organization_admin']` | `/admin/people`, same row menu, shown only for the stranded case. Opus. |
| `admin/local-findings` (GET read, POST raise, PATCH advance tier) | Local findings queue: raise (always at `observation`), advance a tier. | `RAISE_ROLES` organization_admin, admin, coach; weight-bearing tiers `REVIEW_ROLES` organization_admin, admin | `/admin/system` gym view: the read is there; add the raise form and the tier control. Sonnet (no role change). |
| `admin/citation-checks` (GET) | The caller's gym's citation checks. | `REVIEW_ROLES` organization_admin, admin; platform_owner refused (OD-2026-10-10-004 ruling 3) | Already read on `/admin/system` (server side). Nothing more needed. |
| `coach-reviews/get` (POST) | Reads one coach review by id; athlete gets named fields. | `['organization_admin','coach']` | The athlete record: Passbook (`/coach/passbook`) drill-down. Only caller today is `scripts/pilot-gate.mjs:231`. Minors' data: Opus. |
| `goals/get` (POST) | Reads one goal by id (own-words or coach goal); own words go to the coach only. | `['organization_admin','coach','athlete']` | Athlete workspace "My goals" and `/coach/passbook`. Caller today: `scripts/pilot-gate.mjs:198`. Opus. |
| `sessions/get` (POST) | Reads one session by id; the athlete gets named fields (#1558). | `['organization_admin','coach','athlete']` | Session Log detail on the athlete workspace; Passbook for coaches. Caller: `scripts/pilot-gate.mjs:208`. Opus. |
| `coach/behaviour-observations` (GET, POST) | A coach's report of what an athlete did in a drill (lane L49); staff only (Jason 2026-10-18 Q2 "A: Staff only"). | `OBSERVATION_ROLES` coach, organization_admin, admin | The class screen (`/coach/class`) and the athlete's Passbook entry. Minors' data: Opus. |
| `intake/review-queue` (POST) | Reads the intake review queue (cases to review). | `['organization_admin','coach','parent']` | Coach home "Intake review" panel in `components/CoachWorkspace.tsx`, which already calls the sibling `intake/review-action` (line 2119). Role set includes a parent: Opus and Overwatch's approval of any role change. |
| `profile/photo/review` (POST) | The exit from pending for a portrait: approve or block. | `['organization_admin','admin','coach']` | The only screen is `/admin/portrait-review` (admin console, via `admin/portrait-review`). The route stays by ruling (OD-2026-10-09-002: "the portrait review route stays"; a coach releasing a child's portrait must first view it). A coach screen is **Jason's decision** (part c). |
| `shadow/memory` (POST) | Applies a member's correction to a SHADOW memory fact: replace or forget. Applied now, not queued (CL-C10). | Any signed-in principal | A "What SHADOW remembers" panel on the SHADOW page (`/shadow`). It needs a read of the facts, which has no route in this list: **UNVERIFIED** that one exists. Minors' data and safety: Opus. |
| `teach-shadow/labeller-pin` (GET, PUT, DELETE) | The labelling PIN for the shared-tablet hand-over (`labellerCredentials.ts`). | `['organization_admin']` | `/teach-shadow` or the labeller picker on `/teach-shadow/agreement`. Credential: Opus. |
| `platform/organizations/memberships` (POST) | Assigns a role to an account in an organization; no `athlete` role. | `requireMicrosoftAuthenticatedPrincipal`, `['platform_owner']` | `/admin/platform` (Omega). Permissions: Opus. |
| `platform/users/create` (POST) | Creates a login (supported roles list; no athlete). | `['organization_admin']`, despite the `platform/` path | `/admin/people` (Add a person). Opus. |
| `platform/users/microsoft-unbind` (POST) | CL-A19 recovery, platform-owner side. | Microsoft session, `['platform_owner']` | `/admin/platform`, beside the memberships control. Opus. |

## B3. Plumbing: an admin/system view is enough (already an inventory row)

| Route | What it does | Who may call it | Why no user screen |
|---|---|---|---|
| `admin/bootstrap` (POST) | First-owner bootstrap by key; always refuses; rate-limited per IP. | Unauthenticated, key-checked | Called from an operator's shell, never a page. |
| `admin/bootstrap/platform-owner-microsoft` (POST) | Provisions the platform owner identity the sign-in accepts; shares the bootstrap IP bucket. | Unauthenticated, key-checked | Same. |
| `auth/microsoft/callback` (GET) | The OAuth landing leg for Microsoft sign-in. | Entra redirect (no session yet) | Browser redirect, not a fetch. |
| `payments/connect/callback` (GET) | Stripe sends the admin back here with a code; the signed state binds to the admin, org and session. | `CONNECT_ROLES` organization_admin, admin | Stripe redirect, not a fetch. |
| `board/chat`, `coach/chat`, `individual/chat` (POST) | Compatibility adapters; each forwards to the canonical `shadow/chat`. | board: organization_admin, admin; coach: organization_admin, admin, coach; individual: organization_admin, admin, parent | The screens call `shadow/chat` directly (`app/shadow/scout/page.tsx:217`). Candidates for deletion; that is Overwatch's call, not part of this measurement. |
| `shadow/film-study/diagnostic` (POST) | The Film Study measurement probe (#103), not the feature. | `['platform_owner','organization_admin']` | Called by `scripts/pilot-shadow-intake-gate.mjs:1141` only. |
| `shadow/formulas/results` (GET, POST) | Reads or writes formula results. | GET: athlete, parent, coach, organization_admin, admin; POST: coach, organization_admin, admin | `/coach/athlete-intelligence` shows the same outputs through the twin route `coach/athlete-intelligence` (page comment, lines 20-60). No second view. |
| `shadow/jobs/process` (POST) | Manual drain of the SHADOW job queue (routine drain is the in-process worker). | `['platform_owner']` | Operations only. |
| `shadow/research-bridge/export` (GET) | Export for the research bridge service. | `requireResearchBridgeAccess` (the `Research.Export` app role and an allowed client id) | Called by the bridge service, not a page. |

Counts: 15 in B2, 11 in B3 (26). Two routes the loose search flagged were left in B3 even though a user screen could exist (`shadow/formulas/results`, the chat adapters), because the page for them exists through another route.

---

# Part (c): the recommendation

## C1. What is already running (do not duplicate)

SAVEFAIL-P3 (#2378), BB2-FU (#2379, #2382), PUNCH-0 (#2364). Overwatch to close the stale plan PRs #2350 and #2309.

## C2. Build lanes, in order

Sizes are my estimate (INFERRED, from the size of the closest merged PR of the same shape); each is about 400 changed lines outside tests or fewer. The approving ruling is the one that already commissions the work. The model follows the brief: Opus for sign-in, permissions, migrations, minors' data or safety; Sonnet otherwise. "Plan first" means a read-only plan PR and Overwatch's GO, per `CLOUD_LANE_RULES.md`.

| # | Lane | Contents | Model | Approved by | Size |
|---|---|---|---|---|---|
| 1 | **READ-1** (measure only) | Read the three UNVERIFIED rows: `profileDb.ts` display-name read; the events-freeze organization half; DOC-041 and W6-TRK follow-ups. One report. | Sonnet | OD-2026-09-29-002 item 4 (live bugs on the build list); row texts | ~150, docs |
| 2 | **SYS-1** (plumbing view) | On `/admin/system`'s route rows, add what the route does and who calls it for the 11 routes of B3 (a column read from the inventory). | Sonnet | OD-2026-10-06-025 Q7, OD-2026-10-08-013 | ~200 |
| 3 | **SYS-2** (local findings forms) | Raise and advance forms on `/admin/system` for `admin/local-findings`. No role change. | Sonnet | Same | ~300 |
| 4 | **REC-1** (record screens) | `sessions/get`, `goals/get`, `coach-reviews/get` detail on Passbook and the athlete workspace. | **Opus** (minors' data) | Same | ~400 |
| 5 | **REC-2** (behaviour notes) | `coach/behaviour-observations` on the class screen and Passbook entry, staff only. | **Opus** | Jason 2026-10-18 Q2 "A: Staff only" (quoted in the route's header); same | ~350 |
| 6 | **OFF-1** (sign-in recovery controls) | Reset Microsoft sign-in and repair stranded guardian on `/admin/people`; `platform/users/create` as Add a person. | **Opus** (sign-in) | Same; no gate change, plan names each | ~400 |
| 7 | **OFF-2** (platform controls) | Memberships and Microsoft unbind on `/admin/platform`. | **Opus** (permissions, sign-in) | Same | ~300 |
| 8 | **OFF-3** (labeller PIN) | `teach-shadow/labeller-pin` control. | **Opus** (credential) | Same | ~200 |
| 9 | **INT-1** (intake queue) | `intake/review-queue` panel on the coach home. Role set includes parent: plan first. | **Opus** | Same | ~300 |
| 10 | **MEM-1** (SHADOW memory) | Remembered facts and Forget/Replace. Needs a read; plan first. | **Opus** (minors' data, safety) | Same | ~400 |
| 11 | **AS10-4** | The rest of AS-10, from #2018's HANDOVER. | Sonnet | Plan #2018 (Q5 A, Q6 A, Q7 A, Q15 A) | per HANDOVER |
| 12 | **AS8-2** | The rest of AS-8, from #2020's HANDOVER. | Sonnet | Plan on #2020; Q-INK A | per HANDOVER |
| 13 | **TRK-1** | W6-TRK follow-ups, once READ-1 and Jason's four TRK-6b choices are in. | **Opus** (migration: an index and a stored id) | OD-2026-12-02-005 Backbone list item 6 | ~350 |

The production-run table (A6) has no lane: Overwatch runs those on Jason's word.

## C3. Needs Jason's decision (kept apart; each checked against `OWNER_DECISIONS.md`)

Each was searched in the file before it was listed. "Searched" names the terms.

| # | Decision | Why it is Jason's | Checked, not answered in |
|---|---|---|---|
| D1 | Count what the content screen refuses on Teach Shadow? | Row: "Offered to Jason 2026-09-29 and 2026-09-30; not commissioned." | Searched "content screen", "blocked verdict". |
| D2 | Do coaches add quotes, or only the gym admin? | Row: open since 2026-10-03; built admin-only. | Searched "coaches may add quotes", "quotes.*coach". OD-2026-10-03-015 says "(and coaches, if you want)" without an answer. |
| D3 | A coach screen for portrait review (`profile/photo/review`)? | The route stays by ruling (OD-2026-10-09-002) but only admin has a screen; a coach would see a child's portrait. | Searched "portrait review"; OD-2026-10-09-002 rules view-first, not who gets a screen. |
| D4 | The Stripe checkout slice: approve, and the compliance sign-off | Row: owner's compliance sign-off. | Searched "checkout". OD-2026-11-12-002 rules only the donation wording. |
| D5 | Transfer claims: which route (crosswalk, or rewrite against library drills)? | Row: "which route is not decided". | Searched "transfer claims". OD-2026-09-29-005 item 6 puts them in scope only. |
| D6 | Grappling exposure: what is a coach prompted to enter? | Row: "The owner specifies". | Searched "grappling". OD-2026-11-15-012 rules only the gate. |
| D7 | Workout template length and difficulty: allow "not set"? (P8) | OD-2026-11-17-001 made them NOT NULL; showing "not set" needs a migration. | Row text; OD-2026-11-17-001. |
| D8 | Floor Card / Individual Workspace: roles, data model, what unlocks | Row: idea only. | OD-2026-09-29-003 Q7 added it as an idea, nothing more. |
| D9 | AS-13b answers: Q-AS13-2 (video "Release" words), Q-AS13-3 ("Planned Features" panel), CS-18e "Member" | Row: waits on his answers. | Searched "Q-AS13-2", "Q-AS13-3": not found in `OWNER_DECISIONS.md`. |
| D10 | PUNCH-0 plan review, and whether the build after it starts now | OD-2026-12-02-016: "not ruled". | OD-2026-12-02-016, OD-2026-12-03-007. |
| D11 | `assigned_by_account_id` to athletes and guardians | Row: left open by OD-2026-09-19-001. | Searched "assigned_by_account_id". |
| D12 | Technique Hold Under Volume coach text | OD-2026-10-11-009 item 3. | Row. |
| D13 | W4S Q1.11, Q9.1, Q9.2 and the F7 ontology-pooling choice | Rows. | Row text. |
| D14 | Engine-unlock thresholds (D21) | "Not ruled here" in OD-2026-10-08-009. | OD-2026-10-08-009. |
| D15 | Redact the same intake text in `shadow_events` payloads and `shadow_authority_checks.metadata`? | Row: "Not ruled". | Row. |
| D16 | The `SHADOW_EVENT_MODEL.md` section 6 pointer: what it points to | Row: not recorded. | Searched "SHADOW_EVENT_MODEL" in OD-2026-09-29-002: edit mechanics only. |
| D17 | Plate rules (rings and bags; non-training rooms; The Family Room and The Window) | OD-2026-10-08-009 D24: the visual lane proposes, Jason approves. | D24. Nothing proposed yet. |
| D18 | Deleting the three chat adapters (`board/chat`, `coach/chat`, `individual/chat`) | A deletion of routes is its own lane per OD-2026-10-03-002 section 12; D20 "OK as listed" did not name them. | Searched "chat adapter". |

## C4. What this measurement did not do

- It did not read a database. Every "production" fact comes from GitHub run history or the rows, and says so.
- It did not walk any screen. The B2 "view proposal" names a page that exists today in `apps/web/app`; where the page's own design is open, the lane's plan decides it.
- The loose-then-strict path search (B1) can miss a caller that builds its URL from a variable named something other than `ROUTE`, `WINDOWS` or `bodyWrite`'s path argument. I read each of the 37 hits by hand; a repeat search by a lane should do the same.
- ACTIVE_WORK.md was not edited (Overwatch writes rows at merge).
