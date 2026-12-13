# TESTPANELS-1 plan (read-only; no build before "OVERWATCH: GO")

Confirmed at origin/main 721ae84. Paths are under `apps/web`. Labels: OBSERVED = read in code.

## Findings

| Finding | At origin/main | Confirmed? |
|---|---|---|
| 5D-F6 typed text wiped on success | `components/AthleticismTestsPanel.tsx:185-188` (`setSingle/Left/Right/Note('')` after the answer); `MobilityTestsPanel.tsx:192-195`; `ImportedTestsPanel.tsx:105` (`setValue('')`). The save snapshot is taken at press, but the clear is unconditional, so anything typed while the request ran is lost. | Yes, all three |
| 5D-F2 lost reply says "Not saved", retry writes twice | `AthleticismTestsPanel.tsx:192-193`, `MobilityTestsPanel.tsx:161-162`, `ImportedTestsPanel.tsx:108-109` say "Not saved: the server could not be reached." Writers insert `gen_random_uuid()` ids: `assessmentResults.ts:327` (jump/timed), `mobilityTests.ts:~300`, `importedTestResults.ts:~148`. No request key is sent. | Yes, all three |
| 5D-F5 number kept across a test change | `MobilityTestsPanel.tsx:169-173` `chooseTest` sets the unit to the new test's usual unit and leaves `left/right/single` as typed. A number typed as degrees is then sent as cm. (Athleticism: the timed tests are all seconds; imported: `ImportedTestsPanel.tsx` keeps `value` across a test change though units differ, same defect.) | Yes, mobility; same shape in imported, fixed the same way |

No ruling in `docs/current/OWNER_DECISIONS.md` covers these (checked: test panels, request key, typed text). Not already fixed by a merge since the review.

## Fix per finding

**5D-F2, no key column needed.** `pilot.assessments` already has primary key `(organization_id, assessment_id)`, and test day (`testDay.ts:140-146, 238-262`) already writes deterministic ids from a request key with `on conflict do nothing`, then compares the stored row and refuses on a mismatch. Same here, no migration:
- Screen: each panel makes a UUID once per distinct save and reuses it on a retry while the sent body is identical (same pattern as `AthleteGrowthPanel.tsx:176-179`); a 4xx drops the key (nothing written), a success drops it.
- Server: `request_key` is optional on `timed_test`, `mobility_readings`, `imported_test` (absent = today's behaviour, so nothing else that posts breaks). Row ids = `uuidFrom(sha256(['assessment-key', org, key, athlete, protocol, side]))`. The insert becomes `on conflict (organization_id, assessment_id) do nothing`. Rows that conflict are read back by that id; the stored athlete, protocol, date, side, unit and value must equal what was sent, else 409 `ASSESSMENT_REQUEST_KEY_REUSED` with nothing written. Only this organization's rows are read. Same answer (201 + the stored rows) on a true retry. The audit/history row is the assessment itself, so no second row.
- Words: a lost reply says "It is not known whether this saved. Reading the list again." then reloads and says what the list shows: if a matching row is there "It did save"; if not, "It did not save; the numbers are still typed, press Save again." A retry that gets the stored rows back says "Saved (it had already gone through)."
- Jump (`recordJumpResult`) shares `insertPhysicalTestRows`; it gets the same optional key but no screen change in this lane.

**5D-F6.** Capture the sent strings at press. On success clear each field only if its current value still equals what was sent (use the functional `setX(cur => cur === sent ? '' : cur)`).

**5D-F5, my ruling.** Changing the mobility test clears the typed numbers (left, right, single); changing the unit also clears them. Keeping them "when the unit and meaning match" is not safe to decide on screen (hip IR and ER are both degrees but are different tests), so the rule is simply: a number belongs to the test and unit it was typed for. The note, date and method stay. Imported panel: changing the test clears the value. Athleticism: a test change clears the typed times (5-s typed for a 10-m sprint is not the 505).

## Allowlist
`components/AthleticismTestsPanel.tsx`, `components/MobilityTestsPanel.tsx`, `components/ImportedTestsPanel.tsx`, their `.test.tsx` files, `app/api/pilot/coach/assessments/route.ts`, `src/server/pilot/assessmentResults.ts`, `src/server/pilot/mobilityTests.ts`, `src/server/pilot/importedTestResults.ts`, one new `src/server/pilot/assessmentRequestKey.ts` (key to id, same-result compare), one new test `src/server/pilot/assessmentRequestKey.test.ts`, this doc. No role, gate, reader or audit change; `ASSESSMENT_ROLES` untouched. No migration. No new warning, message or AI.

## Size and test
About 230 changed lines outside tests (components ~90, server ~110, helper ~30). Under 400, one PR.

Named test: `cd apps/web && npx jest src/server/pilot/assessmentRequestKey.test.ts components/AthleticismTestsPanel.test.tsx components/MobilityTestsPanel.test.tsx components/ImportedTestsPanel.test.tsx`. Cases: same key twice writes one row and returns the same rows; same key with a different value, athlete or date is 409 and writes nothing; another organization's key does not read or touch this one's rows; lost reply shows "not known", re-reads, then says what the list shows; typing during a save survives; changing test clears numbers. Negative control: the same cases run against origin/main's source and must fail.

Reviewers: two fresh-context subagents before READY, as the brief says.

No CONFLICT. No questions.
