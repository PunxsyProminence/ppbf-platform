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

## Build notes (after OVERWATCH: GO)

- The named database test is `src/server/pilot/assessmentRequestKey.pg.test.ts` (real Postgres), not the `.test.ts` named above; the screen cases are in `components/testPanelsKeyedSave.test.tsx`.
- Overwatch's checks, recorded: (1) the key belongs to one press: two presses with the same test, date and number are two rows (pg case "two presses with the same number are two results"). (2) Corrected or removed between save and retry: no code path in the app corrects or removes an assessment row (grep of `update`/`delete` on `pilot.assessments` found none); the only removal is an athlete's deletion, and a retry for a deleted athlete is refused by the live-athlete check before the key is looked at, so the old number is not brought back and no second row is written (pg case). The coach reads the refusal the screen already shows for a refused save. A row removed by hand in the database cannot be told from a first save and would be written again; no tombstone exists without a table. (3) A key belonging to another athlete: ids hash the organization and athlete in, so it finds nothing of theirs and writes only its own athlete's row; a forced id collision answers 409 with fixed wording that names no one (pg case).
- Reviewer findings fixed: the imported panel no longer claims the list was read (it cannot tell whether the page's re-read worked); a non-keyed post (adding a test) no longer drops a pending key; the "recorded once" line is reset when the key changes or a save is refused; a blank date is pinned to the gym day at the first press, so a retry after midnight finds its rows; `request_key` is parsed only for the saving kinds.
- Known, not changed: a mobility test taken off the list between the first save and the retry gives the same "not on this gym's list" refusal as before (nothing duplicates). "Shows a result like this one" matches on test, date, side and value, so an earlier identical result can satisfy it; the wording is hedged and says a retry records only if the first try did not. The imported panel's list read is the page's (`app/coach/assessments/page.tsx` is not in this PR), so it points at the list instead of reporting what it shows.
- Size: about 430 changed lines outside tests (the plan said 230; the three keyed read-backs and the date pin are the difference).
