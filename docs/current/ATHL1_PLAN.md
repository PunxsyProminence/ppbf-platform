# ATHL-1 plan: speed and change-of-direction tests for one athlete (CAP-D-005 Athleticism)

Lane ATHL-1, started by App Overwatch 2026-12-09 under Jason's finish plan ("Q1 A, Q2 A": finish line = the 464 core capabilities; M3 = coaching depth, physical included) and OD-2026-12-03-011 ("i want to get everything started that missing"). This file is the plan. Nothing is built until Jason answers Q1 to Q3 and a comment starting "OVERWATCH: GO" names the scope.

Base: `origin/main` at `a448f673168488caeaa1a33e16e489b85c6366e0` (after #2516). Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading; UNVERIFIED = not checked.

**In one paragraph.** A coach records, for one athlete, the athleticism tests the gym does not have yet (proposed: a 10-m sprint and a 5 m out-and-back change-of-direction test; Jason chooses, Q1) on the existing Testing page (`/coach/assessments`): the test, the date, the best time in seconds, how it was timed (a fixed list), the turning foot for the turn test, and a note. Each test is a `physical_test` protocol row like the jumps' (`PPBF_ASSESSMENT_PROTOCOLS`, `PROTOCOL_VERSION` 1, created by `ensurePpbfAssessmentProtocols`); a reading is a `pilot.assessments` row written and read by the jumps' module, through the existing coach assessments route with the same roles and gate. The coach reads that athlete's own times back, newest first, with the difference from the previous reading of the same test, timed the same way, on the same turning foot, written as "0.06 s less" or "0.06 s more": no "improved", no score, no ranking, no warning, no gate, no AI. No migration, no new route, no new table.

## 1. What exists today (re-checked on `a448f673`)

- **Record type to reuse: `pilot.assessments` against `pilot.assessment_protocols` rows.** `src/server/pilot/assessmentResults.ts` (OBSERVED): `JUMP_PROTOCOL_IDS` (`:37`), `SHUTTLE_PROTOCOL_ID` (`:43`), `PROTOCOL_VERSION = 1` (`:60`), `PPBF_ASSESSMENT_PROTOCOLS` (`:81-121`: the two jumps, the 20-m shuttle, twelve skill rubrics), `ensurePpbfAssessmentProtocols` (`:132-167`: insert-if-missing, never updates, throws if any row is still absent), `recordJumpResult` (`:224-263`: `result = {value, unit:'cm', best_of:3}`, `administration_kind 'ad_hoc'`), `toEntry` (`:368-386`: any PPBF protocol that is not a jump or the shuttle is read as kind `skill_rating`), `listAthleteAssessmentHistory` (`:398-418`: one athlete, the PPBF protocol ids only, newest first, `HISTORY_LIMIT` 500 with a `truncated` flag). The header (`:28-35`) says no reliability, minimal detectable change or retest interval is claimed; that stays true.
- **Route:** `app/api/pilot/coach/assessments/route.ts`: `ASSESSMENT_ROLES = ['coach','organization_admin','admin']` (`:63`), `requireRole` (`:85` GET, `:141` POST) then `assertActorCanAccessAthlete` (`:87`, `:146`); the gym is the session's, never a parameter. POST kinds today: `mobility_*` (`:152`), `skill_rating_pair_review` (`:173`), `jump` (`:185`), `skill_ratings` (`:196`). `catalog()` offers the jumps only (`:72-80`).
- **Page:** `app/coach/assessments/page.tsx` (`allowedRoles={['coach','admin']}`, `:373`): jump form (`:469-520`), skill ratings, history by jump protocol (`:686-703`), shuttle (`:705-717`), skill families (`:718-735`), `MobilityTestsPanel` (`:741`). Line `:532` tests `h.kind === 'skill_rating'` to decide whether to show "Lower than an earlier rating".
- **Already measured:** countermovement jump height and standing broad jump (OD-2026-10-04-020), the 20-m shuttle on the test day (OD-2026-10-17-026), height on the test day, mobility (PHYS-1). No speed, change-of-direction or coordination test is recorded anywhere (grep of `src/` and `app/` for `sprint`, `505`, `agility`, `change.of.direction`: only drill text, seed-data and research rows; OBSERVED by search, `apps/web` only).
- **The gym's signed-off catalog already holds a sprint test, as a catalog row only.** `seed-data/assessment-catalog/seed_assessment_protocols.csv` row PP-T28 "5 m and 10 m sprint" (Long Road LR-029, D-OQ182: batches CRB-01 to CRB-16 "signed off as drafted", OWNER_DECISIONS.md:7849). Its own text: "timing gates ideally (hand timing has too much error for 5 m). Standing start, front foot 30 cm behind the first gate. 3 attempts, full recovery ... every 8-12 weeks." The catalog has no change-of-direction test. A catalog row is not the coach page's test list (PHYS-1 built its list from D-OQ181 rows the same way), so which tests the page records is Q1.
- **Not proposed, by ruling:** reaction-time tests are on OD-2026-10-17-026's skip list (item 4: kept in app scope, queued after the D3 list, nothing built until ADD NOW is live), so no reactive agility test (for example the reactive Y-sprint) is proposed.

### Every existing reader of the record type I would reuse, and what changes for it

| Reader | What it reads | Effect of new protocol rows and readings |
|---|---|---|
| `listAthleteAssessmentHistory` (assessmentResults.ts:398) | the athlete's rows for PPBF protocol ids | gains the new readings. `toEntry` gets a new kind (`timed`) so they are never read as `skill_rating`; jump, shuttle and rating entries keep their fields and values. The new rows share the 500-entry cap, so an athlete with very many entries reaches `truncated` sooner; the flag still says so. |
| Coach assessments page history (page.tsx:686-735) | filters by jump protocol id, `kind === 'shuttle'`, `skill_family_id` | unchanged: none of those filters matches a `timed` entry. `:532` (`kind === 'skill_rating'`) still means skill ratings only, because of the new kind. |
| Test day (`src/server/pilot/testDay.ts`, `app/coach/test-day/page.tsx:95-100`) | writes and reads only height, the two jumps and the shuttle by id | unchanged; the new tests are not on the test-day form (section 3, "Not built"). Its `ensurePpbfAssessmentProtocols` call will also create the new protocol rows (protocol rows only, no athlete data). |
| Skill ratings that went back (`skillRatingWentBack.ts:154-193`) and pair reviews (`skillRatingPairReviews.ts`) | `ppbf-skill-rating-*` protocol ids only | unchanged. |
| Mobility (`mobilityTests.ts:185`) | refuses a coach-added mobility test whose name equals a PPBF protocol name | the new names join that list (intended; nothing else). |
| Athlete-record route (`app/api/pilot/intake/domain-get/route.ts:29,37,110`) and the intake-case read (`src/server/pilot/intake.ts:2212`) | every `pilot.assessments` row of the athlete, columns by `assessmentColumnsForReader` (`intake.ts:1512`) | **athlete and linked guardian would see the new readings' `result` (value, unit, timing method, turning foot), date, protocol id and recorder role, exactly as they see a jump today; the note (`conditions_note`) stays staff-only.** This is Q2. |
| Data-collection requests (`app/api/pilot/data-collection-requests/route.ts:196`; `assessmentProtocols.ts:89-130`) | protocol rows of the gym; the assessments page's retest queue (page.tsx:133,248) | a coach can ask for a retest of a new test as for a jump (same `physical_test` kind, same roles). |
| Block review (`blockReview.ts:350`) | counts administered assessments in a window | a new reading counts as one administered assessment, as a jump does. |
| Intervention evidence (`interventionEvidence.ts:124`) | whether an assessment id exists for the athlete | a new reading can be cited as evidence, as a jump can. |
| Assessment-catalog seed test (`scripts/backbone-export-assessment-catalog.test.ts:331-336`) | catalog names must not equal a PPBF protocol name | the new names are checked automatically; proposed names differ from PP-T28's "5 m and 10 m sprint". |
| Wall display, wall of names | do not query `pilot.assessments` (`wallDisplayDb.ts:33`, `wallOfNamesDb.ts:20`) | unchanged. |

## 2. The proposed tests and their outside sources

Sources were read through search-engine summaries of each paper's abstract and record pages in this session; this cloud session could not open the full texts (direct fetches were refused by the network policy). Numbers below are as those summaries report them, UNVERIFIED against the full text.

**T1. 10-m sprint (acceleration).** *How:* standing start, front foot just behind the start line, sprint through a line 10 m away; three tries with full rest; the best time. *Measures:* acceleration over a short distance; the catalog row PP-T28 calls acceleration "the physical quality most similar to closing distance in the ring" (LR-029). *Timing without special equipment:* a phone slow-motion video app: MySprint against photocells, split-time correlation r = 0.989-0.999 (Romero-Franco et al., Eur J Sport Sci 2017, doi 10.1080/17461391.2016.1249031; 12 trained adult sprinters, one session). A stopwatch is usable but less exact: trained timers matched electronic timing for group means (ICC 0.988) but single times were faster 67% of the time and no correction factor was possible (Reliability and accuracy of handheld stopwatches compared with electronic timing, J Strength Cond Res 2008, 22(6):1969-1976, doi 10.1519/JSC.0b013e318185f36c); PP-T28 itself says hand timing has too much error for 5 m, so only 10 m is proposed. *Youth:* sprint times at 10-40 m were reliable in adolescent rugby players with timing gates (Leeds Beckett repository, "Reliability and usefulness of linear sprint testing in adolescent rugby union and league players"), and a 0-9.14 m sprint was reliable in youth athletes (J Strength Cond Res 2024, "A comprehensive analysis of 10-yard sprint reliability in male and female youth athletes"). No child-specific stopwatch reliability was found.

**T2. 505 out-and-back, 5 m (change of direction).** *How:* start on a line, sprint 5 m to a turn line, plant on or past it, turn 180 degrees, sprint back through the start line; three tries turning off each foot, full rest; the best time for each turning foot. This is the "modified 505" (two 5 m sprints with a 180-degree turn), as used by Dugdale et al. and Chen et al. below. *Measures:* change-of-direction speed; the two turning directions are judged separately (505 phases, male youth rugby players: non-dominant direction less reliable, entry-time ICC 0.73 vs 0.89; Birmingham City University repository, "Phases of the traditional 505 test: between session and direction reliability"). *Timing without special equipment:* a phone timing app in 62 youth basketball players: inter-observer ICC 0.991, test-retest ICC 0.998; stopwatches inter-observer ICC 0.890 and not recommended by the authors (Chen, Bian, Liao, Bishop, Li, "Validity and reliability of a phone app and stopwatch for the measurement of 505 change of direction performance", Front Physiol 2021, doi 10.3389/fphys.2021.743800). *Youth:* modified 505 in 86 youth soccer players aged about 13.6: ICC 0.81-0.91, CV 1.2-2.0%, two sessions 7 days apart; larger session-to-session differences in younger, less mature players, and the authors advise caution with them (Dugdale, Sanders, Hunter, "Reliability of change of direction and agility assessments in youth soccer players", Sports 2020, 8(4):51, doi 10.3390/sports8040051).

**T3 (alternative). 4 x 10 m shuttle run (speed-agility).** *How:* two lines 10 m apart; four 10-m lengths (40 m), touching or crossing each line; the best time. The exact ALPHA steps (objects carried, number of tries) are UNVERIFIED: the ALPHA manual could not be opened here, and the words would be checked against it before build if Jason picks T3. *Measures:* "motor fitness" (speed and agility) in the ALPHA battery (Ruiz et al., "Field-based fitness assessment in young people: the ALPHA health-related fitness test battery for children and adolescents", Br J Sports Med 2011, 45(6):518-524), which lists it as the one extra test of the extended battery beside the 20-m shuttle and standing broad jump the gym already records. *Timing:* a stopwatch, by the battery's own design. *Youth:* recommended for motor fitness in a systematic review of field tests in youth (Artero et al., Int J Sports Med 2011, 32(3):159-169); test-retest two weeks apart in 123 adolescents aged about 13.6, systematic error near 0 and no learning or fatigue effect (Ortega et al., "Reliability of health-related physical fitness tests in European adolescents. The HELENA Study", Int J Obes 2008, 32 Suppl 5:S49-57).

**Coordination:** none proposed. I found no field coordination test in this pass that needs no special equipment and has youth sources I could tie it to; I did not search further. If Jason wants one, it is its own sourcing pass (a later lane).

**Combined readings: none proposed.** One cited method joins two of these tests: the change-of-direction deficit, 505 time minus 10-m time, which correlated with 505 time but not with sprint time in 17 cricketers (Nimphius, Callaghan, Spiteri, Lockie, J Strength Cond Res 2016, 30(11):3024-3032). It is not an athleticism score, and the evidence is one small adult group; it is Q3, recommended "no". No composite athleticism score is proposed: no source found supports one.

## 3. What I will build (after GO): ATHL-1, one build PR

**Proposed entry words** (each a `PPBF_ASSESSMENT_PROTOCOLS` row, `measure_kind 'physical_test'`, `PROTOCOL_VERSION` 1, created by `ensurePpbfAssessmentProtocols`, insert-if-missing as the jumps):

| protocol_id | name | quality_measured | protocol_summary | equipment_needed | min |
|---|---|---|---|---|---|
| `ppbf-sprint-10m` | 10-m sprint | Acceleration (short sprint) | Standing start, front foot just behind the start line. Sprint through the line 10 m away. Three tries with full rest; record the best time in seconds and how it was timed. | Two lines 10 m apart, and a phone slow-motion timing app or a stopwatch | 10 |
| `ppbf-cod-505-5m` | 505 out-and-back (5 m) | Change-of-direction speed | Start on a line, sprint 5 m to the turn line, plant a foot on or past it, turn and sprint back through the start line. Three tries turning off each foot, with full rest; record the best time for each turning foot in seconds and how it was timed. | Two lines 5 m apart, and a phone timing app or a stopwatch | 10 |
| `ppbf-shuttle-4x10m` (only if Q1 = B or C) | 4 x 10 m shuttle run | Speed and agility | Words checked against the ALPHA manual before build. | Two lines 10 m apart and a stopwatch | 10 |

**What an entry holds.** One `pilot.assessments` row per reading: `assessment_type 'physical_test'`, `protocol_id` above, `protocol_version` 1, `administration_kind 'ad_hoc'`, `administered_on` (a real date, not in the future: the jumps' `parseAdministeredOn`), `assessor_role` = the writer's role, `conditions_note` = the note (up to 500 characters, staff-only by the existing allowlist). `result` = `{ value, unit: 's', best_of, method, side }`: `value` seconds to two decimals, more than 0 and under 30 (under 60 for the 4 x 10 m), a typing-slip bound, not a norm; `best_of` 3 (2 for the 4 x 10 m if the manual says so); `method` one of `phone_app`, `stopwatch`, `timing_gates`, `other` (fixed choices only, because `result` reaches the family read; free text goes in the note, as PHYS-1 did); `side` = the turning foot `left` or `right` for the 505, `none` for the others. One 505 save writes one or two rows (left, right) in ONE statement, as the mobility save does.

**Server (`src/server/pilot/assessmentResults.ts`).**
- `TIMED_PROTOCOL_IDS`, `TIMING_METHODS`, the new seed rows.
- `recordTimedTestResult(writer, input)`: the checks above, `assertLiveAthlete`, then the same insert shape as `recordJumpResult` (the jump insert is factored into one private helper both call; the jump function's inputs, checks, error codes and stored `result` do not change).
- `toEntry`: kind `timed` for the new ids, with `unit`, `method`, `side`; jump, shuttle and skill entries unchanged.

**Route (`app/api/pilot/coach/assessments/route.ts`).** GET's `catalog()` adds `timed_protocols` and `timing_methods`; POST adds `kind: 'timed_test'`. The same `requireRole(principal, [...ASSESSMENT_ROLES])` line and the same `assertActorCanAccessAthlete`, before any write; the session's gym. No other kind changes.

**Page.** `components/AthleticismTestsPanel.tsx` (new), mounted on `app/coach/assessments/page.tsx` beside `MobilityTestsPanel` (one import, one element, keyed by athlete):
- "Speed and change-of-direction tests for <athlete>": pick a test (its "how" and equipment shown), date (blank = today), how it was timed, the best time in seconds (the 505: a Left-foot turn box and a Right-foot turn box; either or both), note; Save. Refusals are the server's sentences.
- Read-back for that athlete only, per test (and per turning foot for the 505), newest first: "9 Dec 2026: 2.14 s (phone app)". Under each reading that has an earlier reading of the same test, same turning foot and same timing method: "0.06 s less than on 1 Oct 2026" / "0.06 s more than ..." / "the same as ...". An earlier reading timed another way: "Not compared: timed a different way" (the stopwatch study above found no correction between hand and electronic times). No "faster", "improved", "better" or "worse"; no colour state; no count, average, best-ever or ranking.
- `src/lib/timedTestChange.ts` (new, pure, no I/O): the comparison above.

**Not built, and why.**
- No composite or athleticism score (no cited method; Q3 covers the one cited two-test reading).
- Not on the test-day form (`/coach/test-day`): the brief names the assessments page; adding a test to the quarterly test day is Jason's choice of the gym's tests (OD-2026-10-17-026 chose that form's contents), not asked here.
- No new screen for the athlete or guardian; nothing on wall or board screens; no reader across athletes; no norms, cut-offs, percentiles, warnings, gates or blocks; no AI.
- No coordination test (section 2).

## 4. Who can read and write what

| Route (all existing, gate unchanged) | Method | Roles | Gate | Reads | Writes |
|---|---|---|---|---|---|
| `/api/pilot/coach/assessments` | GET | `coach`, `organization_admin`, `admin` | `requirePrincipal` + `requireRole` (`:85`) + `assertActorCanAccessAthlete` (`:87`) | this gym's PPBF protocol rows (catalog constants), this athlete's PPBF assessment rows | nothing |
| `/api/pilot/coach/assessments` | POST `timed_test` | the same | the same (`:141`, `:146`), before any write | the same | `pilot.assessment_protocols` (insert-if-missing, this gym), `pilot.assessments` (this athlete, this gym) |
| `/coach/assessments` page | - | `allowedRoles={['coach','admin']}` (`:373`), unchanged | - | - | - |

- No new reader or writer role; organization from the session only; a soft-deleted athlete is refused (route gate and the module's live-athlete check).
- **Athlete and linked guardian: see Q2.** Today the athlete-record route returns every `pilot.assessments` row of the athlete (section 1 table). Without a change, they will see the new readings' result, date and recorder role there, never the note. If Jason picks "staff only", the plan adds one protocol filter to the two family reads (`domain-get/route.ts:110`, `intake.ts:2212`) for athlete and parent readers, and those two files join the allowlist.

## 5. File allowlist (one build PR)

- `apps/web/src/server/pilot/assessmentResults.ts` (edit)
- `apps/web/src/server/pilot/assessmentResults.pg.test.ts` (test)
- `apps/web/app/api/pilot/coach/assessments/route.ts` (edit)
- `apps/web/app/api/pilot/coach/assessments/route.test.ts` (test)
- `apps/web/components/AthleticismTestsPanel.tsx` (new)
- `apps/web/components/AthleticismTestsPanel.test.tsx` (test, new)
- `apps/web/app/coach/assessments/page.tsx` (edit: one import, one element)
- `apps/web/app/coach/assessments/page.test.tsx` (test, only if the mount needs a mock there)
- `apps/web/src/lib/timedTestChange.ts` (new), `apps/web/src/lib/timedTestChange.test.ts` (test, new)
- `apps/web/src/server/pilot/apiRouteInventory.json` (registration file: the two assessments entries' `notes` text only)
- `docs/current/ATHL1_PLAN.md` (this file)
- Only if Q2 = staff only: `apps/web/app/api/pilot/intake/domain-get/route.ts`, `apps/web/src/server/pilot/intake.ts` and their tests.

Files other open PRs hold: checked 2026-12-09 against every open PR's file list with `gh api .../pulls/{n}/files`; the only shared file is the registration file `apiRouteInventory.json` (#2520). No navigation file is touched.

## 6. Named test, size, migration, route

- **Named pass/fail test:** `apps/web/app/api/pilot/coach/assessments/route.test.ts`, run in this session: athlete, parent, board and platform-owner roles refused on `timed_test`; the gate called before any write; a bad test id, method, side, value or date refused with no write; the jump and skill-rating paths unchanged. `apps/web/src/server/pilot/assessmentResults.pg.test.ts` (embedded PostgreSQL, real migration SQL) is extended for the write and read (one athlete's own, another gym or a deleted athlete never written or read, a 505 left+right save is one statement, jump entries keep their shape) and runs in CI's `test:migrations` (this container has no PostgreSQL server; AGENT_KERNEL "Running the tests"). Guards of the gym binding and athlete scoping will be shown red under a mutant before READY.
- **Size:** about 330 changed lines outside tests (assessmentResults.ts about 90, route about 30, panel about 180, page 3, `timedTestChange.ts` about 30); about 360 with T3. If it measures over about 400, it splits into ATHL-1a (server and route) and ATHL-1b (panel), in that order.
- **Migration:** NONE. **New route:** NONE. **New table:** NONE. **Role or gate change:** NONE.

## 7. Questions

See the PR body: Q1 to Q3 for Jason.
