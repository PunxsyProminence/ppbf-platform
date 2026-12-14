# TESTPANELS-2 plan (read-only, no code yet)

Lane TESTPANELS-2, App build lane, 2026-12-14. Findings 36-F7, 36-F8, 36-F9, 36-F12 on the coach's Testing page. All paths under `apps/web`. Confirmed at origin/main `8b62a91c`. This file is the plan; the PR body carries the same text. Nothing is built until a comment starting "OVERWATCH: GO".

## Confirmed at origin/main

| Finding | Status | Where (OBSERVED, read in code) |
|---|---|---|
| 36-F7 | CONFIRMED | `app/coach/assessments/page.tsx:930` `onSaved` closes over the athlete whose panel saved and calls `loadQueue(athleteId, true)`. `loadQueue` (:283) numbers every call with `latestQueue` and keeps only the newest; it never checks `currentAthlete`. So A's answer, sent after B was picked, is the newest number and lands over B's list. `loadAthlete` (:239) does check `currentAthlete`, so history is safe but the request is still sent. |
| 36-F8 | CONFIRMED | `components/ImportedTestsPanel.tsx:119`, `AthleticismTestsPanel.tsx:204-205`, `MobilityTestsPanel.tsx:180-181`: each says Save again "records it only if the first try did not". The keyed body includes note and date (`ImportedTestsPanel.tsx:103`, `AthleticismTestsPanel.tsx:185`, `MobilityTestsPanel.tsx:160`), so a changed field gets a new key and is a new result. |
| 36-F9 | CONFIRMED, and the fix needs a server change | `ImportedTestsPanel.tsx:108`, `AthleticismTestsPanel.tsx:190`, `MobilityTestsPanel.tsx:168` fill a blank date from `gymDayIso()` on the tablet. Server: the route (`app/api/pilot/coach/assessments/route.ts:187`) already passes its own gym `today`, and `parseAdministeredOn` / `parseDate` use it for a blank date. BUT `findKeyedSave` (`src/server/pilot/assessmentRequestKey.ts:90`) refuses a returning key when `have.administered_on !== administeredOn`. If the client sends blank and a retry lands after gym midnight, the server's `today` is a new day, the stored row has the old day, and the retry gets a 409 (key reused) instead of finding its own row. See Question 1. |
| 36-F12 | CONFIRMED in all three panels | `ImportedTestsPanel.tsx:146` (`setValue(v => v === sentValue ? '' : v)`), `AthleticismTestsPanel.tsx:231-234`, `MobilityTestsPanel.tsx:263-266` (caller of `post`). Changing the chosen test already clears the numbers (`AthleticismTestsPanel.tsx:267`, Mobility `clearNumbers`), so a number typed for the next test during a save that equals the one just sent is cleared. |

None is already fixed or ruled. `docs/current/OWNER_DECISIONS.md` searched by subject (request key, test date, gym day, testing page): no entry rules on these four.

## Fix per finding

### 36-F7
Ruling: a read for an athlete who is no longer chosen is not sent, and its answer never lands.
- `page.tsx` `loadQueue`: first line, `if (id && currentAthlete.current !== id) return;` before numbering and before any fetch. A bare `!id` still clears as today. `loadAthlete` gets the same first-line check (it already drops the answer; now it does not send).
- Every read that a save, a return or `onSaved` can start for an athlete who has been left (list):
  1. `page.tsx:930` `onSaved`: `loadAthlete(A, true)` and `loadQueue(A, true)`. Fixed by the two guards above.
  2. `page.tsx:338` and `:348`, `closeRequest` failure paths: `loadQueue(id, true)` after an awaited PATCH with no check that the coach is still on `id`. Same bug, same guard fixes it. `:358` is behind an existing check; the guard covers it too.
  3. `page.tsx:414` `post()` -> `loadAthlete(forAthlete)`: already preceded by `stillCurrent()`; covered by the guard.
  4. `page.tsx:314` `rereadChosen` (return to front): reads `currentAthlete.current`, so it is always the chosen athlete. No change.
  5. `AthleticismTestsPanel.tsx:198,237` and `MobilityTestsPanel.tsx:176,214` `reload()` after a save, and the panels' `onSaved` call (`bumpRetest`, which makes the retest panel read): the panels are keyed on the athlete, so after a switch the old panel is unmounted but its save continues and still fetches for A and calls `bumpRetest`. Fix: a `mounted` ref in each panel; after the save reply, `reload()` returns null without fetching, and `onSaved` is not called, once unmounted. The new athlete's panels are not touched.
  6. `ImportedTestsPanel` `onSaved` (:116, :147): the page callback of item 1. Covered.
  7. `useRereadOnReturn` reads in the panels: not started by a save; they read their own `athleteId` and are aborted on unmount. No change.
- Reads added or repeated: none added; this removes sends. Screen while it runs / on failure: unchanged. Server: fewer requests (no read for a left athlete).
- Failed read keeping an old list: not changed by this PR, so no count/badge/"nothing needs you" line changes meaning. (The queue list and its "unavailable" state are untouched.)
- Test, named: `app/coach/assessments/page.test.tsx` "a save finishing after the coach picked another athlete does not read or show the first athlete's requests". Case: save for A held open, pick B, release A's reply; assert no GET `data-collection-requests?athlete_id=A` after the switch and B's list is B's. Second case: `closeRequest` PATCH 500 for A then switch to B; same assertion. Panel tests: a save reply after unmount sends no read and calls no `onSaved`.
- Negative control: the same cases run against origin/main's source, shown failing, before the fix is applied.

### 36-F8
Ruling: add "If you change anything, it is saved as a new result." in all three panels; the saving rule does not change. The sentence is added after "...records it only if the first try did not." in the three lost-reply messages per panel (Imported: one; Athleticism: two; Mobility: two). No other wording changes. Test: each panel's existing lost-reply test asserts the sentence. Negative control: against main the assertion fails.

### 36-F9
- Client, all three panels: a blank date is sent as blank (`administered_on` absent). `gymDayIso` import dropped from each panel. The `pending` ref no longer carries `on`. The retry rule (same body -> same key) is untouched.
- Lost-reply "list shows it" check (Athleticism `shows`, Mobility `shows`): it compares against `pinnedOn`, which the client no longer knows when the date is blank. See Question 2.
- Server (needs approval, see Question 1): `findKeyedSave` takes the date as optional; when the original request had no date, a returning key matches its own rows on athlete, test, side, note and result, and the stored day is the answer. When a date was typed, it is compared as today. The three writers (`importedTestResults.ts`, `assessmentResults.ts` jump and timed, `mobilityTests.ts`) pass "was blank". No route change, no migration, no change to who can write.
- Prove with a database test (real Postgres, in the existing `.pg.test.ts` files for imported, timed/jump, mobility): save with blank date at gym day D1 and key K; retry the same body and K with `today` = D2 (the day after); expect the same row id, exactly one row, and the stored day D1. A control: a retry with a different number and the same K still gets the 409 and writes nothing. Also: blank-date first save stores the server's `today`, and a typed date is stored as typed. Negative control: the same retry against main's `findKeyedSave` gets 409 (watched). CAN'T from here: this container has no Postgres (AGENT_KERNEL.md, "Running the tests"), so I cannot run `.pg.test.ts`; `pre-release-migrations.yml` / the Windows PC run them. I will say so in the PR and label the database claim UNVERIFIED until a run exists.

### 36-F12
Clear a typed number only if the test chosen is still the one sent. Each panel records the chosen test id (Mobility: test and unit) when the save starts, and the clear checks the id now chosen (a ref updated on change). Same for the Mobility caller that clears readings. Imported: `value`; Athleticism: `single/left/right`; Mobility: `left/right/single`. Notes still clear on the existing equality rule (a note belongs to the result sent; not named by the finding). Test per panel: save test X with 10; during the save choose test Y and type 10; after the reply Y still shows 10. Negative control: fails on main.

## PR split, allowlist, size
One PR. Allowlist:
- `app/coach/assessments/page.tsx`, `page.test.tsx`
- `components/ImportedTestsPanel.tsx`, `AthleticismTestsPanel.tsx`, `MobilityTestsPanel.tsx` and their `.test.tsx`
- Only if Question 1 is approved: `src/server/pilot/assessmentRequestKey.ts`, `assessmentResults.ts`, `importedTestResults.ts`, `mobilityTests.ts` and their `.pg.test.ts` files.
Not touched: the route, `gymTime.ts`, any role/gate, any migration, workflows, `package.json`.
Size: about 120 changed lines outside tests (client ~90, server ~30). Under 400.

## Collisions
Checked every open non-dependency PR's file list (2734, 2735, 2736, 2737, 2738, 2479, 2408, 2364) against the allowlist: no shared file. The dependency bumps touch lockfiles only.

## Reads and failed reads (every-lane-added)
No read is added. Two reads in the page are removed for a left athlete; panel reloads after unmount are removed. No failed read keeps a new old list on screen, so no count, badge or "nothing needs you" line is added or changes. A 5xx or dropped connection on a save stays "not known": the existing re-read-then-say flow is kept.

## Questions
See the PR comments / body: QUESTION 1 (server file allowlist for 36-F9) and QUESTION 2 (lost-reply check with a blank date).
