# TESTREC-1 PR b plan (D1; read-only, nothing is built)

Read on `origin/main` at `480fdab` (PR a, #2692, merged). D1 is an AI decision (two Claude reviewers who ran nothing) under Jason's 2026-12-11 words, "i am going to let AI finsih an approve everything, ill review everything at the end of the build"; it is not his own ruling. Overwatch agreed the unit list and the left-out list on #2692 ("OVERWATCH: GO ... 4.").
Rulings checked in `docs/current/OWNER_DECISIONS.md`: nothing rules on recording the imported tests. OD-2026-10-04-020 (jump tests) and the mobility module are not reversed.

## Finding D1 at origin/main (re-checked)

- CONFIRMED. The imported rows are `apps/web/seed-data/assessment-catalog/seed_assessment_protocols.csv` (PP-T01 to PP-T46; version 1 by the import spec, `specs/assessmentProtocols.ts:45`). `grep PP-T` over `app/`, `src/`, `components/` finds only the import specs and the content-import tests; no writer or reader. The history read takes only the gym's own protocols (`assessmentResults.ts`, `listAthleteAssessmentHistory`, `PPBF_PROTOCOL_IDS`).
- UNVERIFIED: whether the import has loaded these rows into any gym's database. The writer refuses a protocol the gym has no active row for, and the panel then says the test is not loaded.

## The three tests (units from the protocol text, quoted)

| Protocol | Unit | Where the text says it |
|---|---|---|
| PP-T17 Sum of 7 skinfolds | mm | "Track the raw sum in mm" |
| PP-T22 Drop jump RSI | m/s | "(using height/contact-time in m/s)" |
| PP-T29 30-15 IFT (VIFT) | km/h | "starting at 8 km·h⁻¹ ... VIFT, the velocity of the last completed stage" |

Left out (agreed on #2692): PP-T10, T13, T18, T19, T28 (D1 names them); PP-T16 (own module); PP-T01, T02 and T35 to T46 (rubrics, questionnaires, wellness, other: reference only); PP-T03 to T08 (the mobility module records them); PP-T20 (the existing jump record); and every other physical test that has several numbers or no stated unit (PP-T09, T11, T12, T14, T15, T21, T23 to T27, T30 to T34, T39), each reason as in `TESTREC1_PLAN.md`.

## What will be built (one PR)

- **Server** `src/server/pilot/importedTestResults.ts`: a table of the three tests with their unit and a typing-slip bound (PROPOSED, not a norm; 0 to 500 mm, 0 to 10 m/s, 0 to 30 km/h; the slip bound is not a good or bad label). `recordImportedTestResult` takes the athlete, protocol id, one number, date (not in the future), optional note (500 characters) and writes one `pilot.assessments` row in ONE statement, as `mobilityTests.ts` does: the protocol's active row of this gym (its own `protocol_id` and `protocol_version`), the live athlete, `assessment_type 'physical_test'`, `administration_kind 'ad_hoc'`, `result {value, unit}` with the unit from the table, never from the client. `listImportedTests` and `listImportedTestResults` read this gym's active rows and this one athlete's results (newest first, 200 at most, `truncated` flag), coach side only.
- **Route** `app/api/pilot/coach/assessments/route.ts`: POST kind `imported_test` behind the same roles and gate as the other kinds; GET adds `imported_tests`, `imported_results` (with assessment id, protocol id and version), or `imported_unavailable: true` when that read fails, leaving the rest standing. No new route, so no route-inventory change. No `ensure`: this writer never creates a protocol row.
- **Panel** `components/ImportedTestsPanel.tsx`: the test's name and its protocol text, one number box labelled with the unit, a date, a note, Save; this athlete's saved results listed as recorded (value, unit, date), no total, no average, no "good or bad". A test the gym has not loaded is listed as "Not loaded for this gym" with no box. Mounted on `/coach/assessments`; Close request (PR a) also offers these results for a request of the same test and version (the page reads `imported_results` beside its history).
- **Unchanged:** roles, gates, organization scope, the athlete and guardian reads (these results are not in the protocol list those reads use; INFERRED, a reviewer checks), PP-T16, mobility, jumps. No new warnings. No migration.

MIGRATIONS: NONE

## File allowlist
1. `apps/web/src/server/pilot/importedTestResults.ts` (new)
2. `apps/web/src/server/pilot/importedTestResults.test.ts` (new; unit, mocked database; also reads the seed CSV and fails if a unit stops matching its text)
3. `apps/web/src/server/pilot/importedTestResults.pg.test.ts` (new, mirrors `mobilityTests.pg.test.ts`; CI runs it, I have no database)
4. `apps/web/app/api/pilot/coach/assessments/route.ts` and `route.test.ts`
5. `apps/web/components/ImportedTestsPanel.tsx` and `ImportedTestsPanel.test.tsx` (new)
6. `apps/web/app/coach/assessments/page.tsx` and `page.test.tsx` (mount the panel; Close request reads `imported_results`)
7. `apps/web/package.json` (one `test:migrations:imported-tests` line, as for mobility; shared add-a-line file, origin/main merged in before READY)
8. `docs/current/TESTREC1B_PLAN.md` (this plan)

Open PRs checked with `gh api` at `480fdab`: #2696 touches `package.json` and `apiRouteInventory.json`, #2708 and #2695 touch `apiRouteInventory.json`; only the shared add-a-line files, and this PR adds no inventory row. No open PR touches the coach assessments route or page.

## Named test
`cd apps/web && npx jest src/server/pilot/importedTestResults.test.ts components/ImportedTestsPanel.test.tsx app/api/pilot/coach/assessments/route.test.ts app/coach/assessments/page.test.tsx -t "imported test"`
Cases: each unit matches its seed text; the client's unit is ignored; a protocol off the list, a left-out test and a test the gym has not loaded are refused with nothing written; a bad number (negative, zero, over the bound, not a number) and a future date are refused; same roles and athlete gate on POST; the athlete read of history does not list these; the panel sends the number and shows the unit; Close request offers an imported result of the same test and version. Negative control: the same cases fail against `origin/main`'s source.

## Size
About 420 changed lines outside tests (server 170, route 45, panel 170, page 35). Slightly over 400 and needed: the writer, its route kind, the screen and the Close request link only work together.
