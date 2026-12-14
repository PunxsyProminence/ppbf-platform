# OFFICE-1 PR a: the athlete record and intake (plan)

Brief: wave 6 lane briefs, section OFFICE-1, PR a (branch `overwatch/lane-briefs`, not merged).
Base: origin/main `794bd80b`. Paths are under `apps/web`. Labels: OBSERVED (read in code), INFERRED.
No migration. No role, gate, consent rule or reader change. Who may edit which field (`assertAthleteUpdateAllowed`) stays as it is.

PR b (attendance and memberships, items 7 to 11) gets its own plan and GO after PR a merges. Its findings are confirmed in section 9 so the split is visible now.

## 1. Findings, confirmed at origin/main

1. **Editing an athlete sends the whole record with no check.** OBSERVED.
   - `app/admin/athletes/page.tsx:486-510`: `submitRecord` sends every field, each one the typed value or the value the form was opened with, and `updated_at: new Date().toISOString()` (the browser's clock).
   - `app/api/pilot/athletes/update/route.ts:41-48`: validate, `getAthleteById` (a plain read, no lock), `assertAthleteUpdateAllowed`, `upsertAthlete` (pooled, outside any transaction), then the audit row (`:58-72`) as a second separate write.
   - `src/server/pilot/entities.ts:33-71`: `upsertAthlete` overwrites every column; `emergency_contact` and `emergency_contact_note` both take `$7`.
   - The only sender: searched every `.ts`/`.tsx` for `athletes/update`; only `app/admin/athletes/page.tsx:493` sends (the rest are tests and a comment in `privacyTiers.ts:161`).
   - "Left the gym" and "back" go through the same `submitRecord` (`page.tsx:546-557`).
2. **A lost answer on that save reads "not saved".** OBSERVED. `page.tsx:510-523`: a 5xx, a dropped connection and an unreadable body all end in `'That correction was not saved.'`. No deadline on the request.
   - Also OBSERVED in the same file: `load()` (`page.tsx:229-238`) treats a 2xx whose body cannot be read as an empty roster that loaded. The 409 path below depends on this read, so it is fixed here too.
   - Also OBSERVED: the Save, "Left the gym" and "Back" buttons use `disabled={busy}` (`page.tsx:916`, `:970`, `:978`).
3. **An upload that worked reads "Upload processing failed" when only the refresh after it failed.** OBSERVED. `app/admin/shadow/page.tsx:1895-1955`: after the upload answers OK, `await refreshBackendQueue()` (`:1937`) throws on a failed read (`:1336-1344`); the one `catch` (`:1946`) writes `Upload processing failed: ...` and sets the upload error. Also `await response.json()` (`:1901`) has no catch, so a 2xx whose body cannot be read is reported as a failed upload; a dropped connection or a 5xx is reported as a failure, not as "not known". No deadline.
4. **The intake queue stops at the newest 25 and does not say so.** OBSERVED.
   - `page.tsx:1292-1297` sends `{}` to `shadow/review-projection`; `src/server/pilot/shadowReadModels.ts:1045` defaults the limit to 25 (cap 200); the route returns `total` (`app/api/pilot/shadow/review-projection/route.ts:44`), which the page never reads.
   - The status filter and "Oldest First" (`page.tsx:2183-2208`) work on the rows read. With nothing matching, the page says "No pending intake items" even when older cases exist.
   - The order is `coalesce(se.created_at, c.updated_at) desc` with no second key (`shadowReadModels.ts:1105`), so paging by offset can repeat or skip a row on a tie.
5. **A stale screen can overwrite another person's decision.** OBSERVED.
   - Reject (`app/api/pilot/intake/review-action/route.ts:207-279`) has no status check: it writes `rejected` over any status, `promoted` included.
   - Approve's check (`route.ts:304`) reads the status before any lock (`:166`), so two screens race.
   - `src/server/pilot/intake.ts:505-533`: `updateIntakeCaseStatus` updates by id only.
   - The send carries no status (`page.tsx:1556`).
   - Not a fault, kept: promote already locks the case and refuses unless it is still approved (`intake.ts:1968-1987`, `assertIntakeCaseStillApproved`).
6. **The decision saves first and its audit row second.** OBSERVED. Reject: `route.ts:210` then `:218`, both pooled. Approve: `:313` then `:321`. Promote does both in one transaction (`route.ts:573-791`) and writes its shadow event, research requirement and metric after commit through `afterCommit` (`route.ts:79-92`, `:797-848`).

### A conflict with existing design (question 1)
"Promoted is final" (brief, item 5) ends a path the code keeps on purpose: promoted, then Reject, then Approve, then Promote again re-runs the promotion for the same athlete.
- `route.ts:299-303` says an admin "has to move it out of 'promoted' deliberately".
- `intakeCasePrimaryAthlete.pg.test.ts:675-679` tests the state after that re-run. It sets the state with a direct SQL write, not through Reject, so it needs no change.
- `src/server/pilot/intake.ts:1990-1996` describes it.
- A separate way to issue a new activation code exists (`app/api/pilot/admin/activation-codes`).
- Searched `docs/current/OWNER_DECISIONS.md` ("re-promot", "reject" with "promoted", "re-provision"): no owner ruling on it.

## 2. Fix per finding

### Item 1, the athlete save (server)
- `src/server/pilot/validation.ts`: new `validateAthleteUpdatePayload` beside `validateAthletePayload`, which create keeps using unchanged. It takes the ten fields as now plus `opened`: the seven correctable values the form showed (`full_name`, `dob`, `weight_class`, `gym_status`, `emergency_contact`, `active_flag`, `coach_id`). Without `opened`, or with any of its keys missing, the send is refused with 400: "This page is out of date. Reload the page and make the change again."
- `src/server/pilot/entities.ts`: new `getAthleteForUpdate(client, organizationId, athleteId)`, which is `select * ... for update` on the caller's transaction.
- `app/api/pilot/athletes/update/route.ts`, in this order:
  - `requirePrincipal`, `requireRole`, validate and `assertActorCanAccessAthlete` stay first, before any read.
  - Then one `withTransaction`: lock and read the row; compare each `opened` value with the row through the same `comparable` (`calendarDayKey`, so `dob` compares as a day); `active_flag` compares as a boolean.
  - If any differs: 409, nothing written, body `{ error, code: 'ATHLETE_RECORD_CHANGED', changed_fields: [names] }`. Names only, no values.
  - Else `assertAthleteUpdateAllowed(principal, locked row, payload)`, `upsertAthlete(..., client)` and `writePilotAuditEvent(..., client)`.
  - `emergency_contact_note` is still written from the same `$7`. The audit row keeps field names only, never a date of birth or contact text.
  - `updated_at` is not compared. The server writes its own clock into it, as the create route does (`validation.ts:174-181`); a value sent by an older tab is ignored and not refused. INFERRED from the brief ("written from the browser's clock"). It is two lines, and can be dropped if Overwatch prefers.

### Items 1 and 2, the athlete save (page)
- `app/admin/athletes/page.tsx` keeps `openedRef`: the seven values the record had when it was opened, or when it was last taken in after a 409. It is sent as `opened`.
- 409 `ATHLETE_RECORD_CHANGED`: nothing is saved. The page reads the roster again.
  - Each field the person changed (draft differs from opened) keeps what they typed.
  - Each field they did not touch takes the new value.
  - `opened` becomes the new record.
  - Notice: "Someone changed this record since you opened it: <field labels>. Nothing was saved. Your changes are kept; check them and save again."
  - If that read fails: "Nothing was saved, and the record could not be read again. Reload before saving." `opened` stays old, so a second save is refused again.
- Lost answer (dropped connection, timeout, 5xx), one 15-second deadline on the request and its body: "It is not known whether this saved." Then the roster is read again and the page says what the record shows. If every sent field matches: "The record shows your change." If not: "The record does not show your change. Your typing is kept." If the read fails, it says the record could not be read.
- A 2xx counts as saved, whatever its body.
- Any other 4xx is a refusal with the server's words.
- A newer save or record switch wins: each read and save is numbered, and an answer for another athlete or an older save is dropped.
- `load()`: a 2xx whose body is not a list is "unavailable", not an empty roster.
- Save, "Left the gym" and "Back" use `aria-disabled` and a ref guard instead of `disabled` while a save runs (the pattern in `app/coach/stopped-coming/page.tsx`, `ReachedOutMark`). The disabled look stays through the existing `aria-disabled` classes, and focus is not moved.
- What the reads take off the screen: none. The roster stays on screen while a re-read runs. A failed re-read keeps the old list and says so in the notice above. The roster's "unavailable" line already exists (`rosterLoad`). Counts that use the list: the roster count and the "rows could not be read" line, both under `rosterLoad`.
- What they make the server do: one extra `athletes/list` read after a 409 or a lost answer, which happens now after every save anyway.

### Item 3, the upload (page)
- In `processUploadedPdf`, the upload and the refresh are separate steps.
- Upload answered 2xx: the file is in. If the body can be read, the case is staged as now. If not: "The file is in. Its case number could not be read." Then the queue is refreshed. If that refresh fails: "<file> is in as case <id>. The list could not be refreshed." It is not marked as an upload error, and the console line reads "Uploaded; list refresh failed".
- Upload answered 4xx: a refusal, as now.
- Dropped connection, timeout (60 seconds over the request and body; PDFs can be large) or 5xx: "It is not known whether <file> went in. Reading the queue to check." Then the queue is read. If a case named `SHADOW upload: <file>` (`app/api/pilot/shadow/upload/route.ts:167`) newer than the press is there: "The queue shows <file> as case <id>. Do not upload it again." If not: "The queue does not show <file>. Upload it again if you need it." If that read fails, the page says so.
- The upload button keeps `disabled={isUploading}` (`page.tsx:2314`): it opens the file picker, and focus is then on the picker, not the button. INFERRED; say if you want it changed too.

### Item 4, the queue (page, plus two lines in `shadowReadModels.ts`; question 2)
- Reads ask for 25 at a time. Above the list the page says "Showing N of TOTAL cases".
- When N < TOTAL, a "Show older" button reads the next 25 at `offset = N`, adds them, and drops ids already on screen.
- A refresh after a write reads the same span again from the top: `limit = N` up to 200, then by pages.
- The status filter goes to the server, so it filters before the cut: Pending, Approved, Rejected and Imported map to `pending_review`, `approved`, `rejected` and `promoted`. The total is then the filtered total. This needs question 2 A: the server filters on the case's own status, so the row must show that status too.
- "Oldest First" and "Status A-Z" sort the rows read. While N < TOTAL, the page says "Sorted among the N shown; TOTAL - N older are not loaded".
- "No pending intake items" shows only when TOTAL is 0. A filtered empty result says "No cases with this status".
- What it takes off the screen: nothing while a read runs. A failed read already hides the list and blocks the decision keys (`page.tsx:1337-1343`, `intakeQueueNotRead`). The "Showing N of TOTAL" line is hidden with it.
- What it makes the server do: one projection query and one count per 25 rows, the same as now per read. The refresh after a write asks for up to N rows in place of 25.

### Item 5, the stale screen (server and page)
- The page sends `expected_status`: the case's own status as last read (needs question 2 A).
- `route.ts`, reject and approve: inside one `withTransaction`, lock the case row (`for update`) and read its status.
  - `promoted`: refused 409 `INTAKE_CASE_PROMOTED`, "This case is already imported. That is final." (needs question 1 A).
  - Differs from `expected_status`: refused 409 `INTAKE_CASE_CHANGED`, "This case changed since your screen read it. It is now <status>. Nothing was saved."
  - `expected_status` missing: 400 "Reload the page".
- Approve over a Reject stays possible when the screen showed the Reject (`expected_status: 'rejected'`).
- The update matches on the status it locked.
- Promote: unchanged. It already locks the row and refuses unless the case is approved.
- Page, on a 409: read the queue again and show the server's words on that row, through the existing `rowNotices` path.
- `intake.ts`: new `lockIntakeCaseStatus(client, organizationId, intakeCaseId)`, which returns the status under `for update`. `updateIntakeCaseStatus` is unchanged and runs on the client.

### Item 6, the decision and its audit row together
- Reject and approve: the status update, the documents' `review_status` update and the audit row share the one transaction from item 5.
- After commit, through the existing `afterCommit` (logged, still 200), as promote does: the shadow event, the research requirement and the telemetry metric. Today a failure in one of them answers 500 after the decision has stood.
- Side effect, named: the queue's row label comes from the latest shadow event (`shadowReadModels.ts:1052-1058`). If that event fails after commit, the label lags; the check uses the case's own status (question 2 A), so it does not.

## 3. File allowlist (PR a)
- `app/admin/athletes/page.tsx`, `app/admin/athletes/page.test.tsx`
- `app/api/pilot/athletes/update/route.ts`, `app/api/pilot/athletes/update/route.test.ts`
- `src/server/pilot/validation.ts` (the athlete update payload only)
- `src/server/pilot/entities.ts` (`getAthleteForUpdate` only)
- `app/admin/shadow/page.tsx`, its existing tests under `app/admin/shadow/`
- `app/api/pilot/intake/review-action/route.ts`, `app/api/pilot/intake/review-action/route.test.ts`
- `src/server/pilot/intake.ts` (`lockIntakeCaseStatus` only)
- **Asked, question 2:** `src/server/pilot/shadowReadModels.ts`, two lines in `getShadowReviewProjection`: select `c.status as case_status`, and add `c.intake_case_id desc` as the second order key. Plus its type in the same file.
- New: `src/server/pilot/athleteUpdateStale.pg.test.ts`, `src/server/pilot/intakeReviewDecisionCheck.pg.test.ts`
- Registration: `apps/web/package.json` (two pg test scripts) and `scripts/ci-classify-paths.mjs` if the new pg tests need it.
- If question 1 is answered A, the comments that describe the re-run path are corrected: `route.ts:299-303` and `intake.ts:1990-1996`. `intakeCasePrimaryAthlete.pg.test.ts` sets its state by direct SQL and stays as it is. Any `route.test.ts` case that rejects a promoted case is changed to expect the 409.

Open PRs: checked the files of every open PR at the time of writing. None holds any file above. No other wave 6 lane names these files (SAFEQUEUE, VIDREVIEW, LIVECLASS, ONELINE, CLEARED, FILMCAP, COACHWORDS; ONELINE's `app/shadow/page.tsx` is a different file).

## 4. Tests
- **Pass/fail test (named):** `src/server/pilot/athleteUpdateStale.pg.test.ts` and `src/server/pilot/intakeReviewDecisionCheck.pg.test.ts`, on a real database:
  - Two tabs open the same athlete. The first saves a new emergency contact. The second saves a weight class with the old `opened`: refused 409. The emergency contact from the first save is still on the row, in both columns, and only one audit row exists.
  - "Left the gym" from a stale tab is refused the same way.
  - A send without `opened` is refused 400.
  - Reject over a promoted case: refused 409, status still `promoted`, no audit row.
  - Approve with `expected_status: 'pending_review'` on a case now rejected: 409. With `'rejected'`: approved.
  - An audit write that fails (a trigger that raises on the intake case audit insert, test-only) leaves the case at its earlier status: no decision stands without its record.
- Unit tests:
  - Athletes page: a 409 keeps typed fields, takes untouched ones and names the changed ones. A lost answer says "not known" and then what the record shows. An unreadable 2xx on the list is unavailable. The buttons are not `disabled` after a press.
  - Shadow page: an upload OK with a failed refresh says the file is in. A lost upload answer reads the queue and reports it. "Showing N of TOTAL" and Show older. The filter is sent to the server. `expected_status` is sent.
  - Route tests for 409, 400 and `afterCommit`.
- **Negative control:** the two pg suites and the new unit cases are run against origin/main's source of the changed files, and the failures are recorded in the PR.

## 5. Size
About 230 changed lines outside tests:
- athletes page about 80
- update route, validation and entities about 45
- shadow page about 70
- review-action route and intake.ts about 35
- shadowReadModels.ts 3

That is above the brief's "about 200" because of the queue paging and the upload split. It is under the 400 cap.

## 6. Reviewers
Two fresh-context reviewers:
- One checks each fix against its finding and edge cases.
- One checks that no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations: coach edits of `coach_id`, an athlete's own row, `admin` versus `organization_admin`, parent readers of the queue.

## 7. Questions

QUESTION FOR App Overwatch: does "Promoted is final" end the Reject-then-re-promote path that the code and tests keep on purpose?
- A (recommended): yes. Reject and Approve both refuse a promoted case (409). A lost or unused activation code goes through `admin/activation-codes`.
- B: Reject of a promoted case stays possible but needs `expected_status: 'promoted'` (the screen showed it imported). Only the stale-screen half of item 5 is built.
- C: hold item 5's promoted rule; build the rest.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "re-promot", "reject" with "promoted", "re-provision"), `docs/current/CLOUD_LANE_RULES.md`, the wave 3, 5 and 6 briefs, this PR's comments.

QUESTION FOR App Overwatch: may PR a add two lines to `src/server/pilot/shadowReadModels.ts` (outside the brief's file list)?
- A (recommended): yes, both lines:
  - Return `case_status` (the case's own `c.status`). The row shows it, the filter uses it, and the send carries it. Today the row's status comes from the latest event, and any other later event (a document review) shows `pending_review` while the case is `approved` (`shadowReadModels.ts:1052-1058`). The check would then refuse good sends, and the server's status filter would not match the label.
  - Add `c.intake_case_id desc` as the second order key, so Show older neither repeats nor skips.

  The same read also serves `listReviewQueue` (`intake.ts:258`, `intake/review-queue` route). Its rows gain one field and keep their order apart from ties.
- B: no. The page sends the label's status and the server compares it with the label's rule, filter and sort stay on the rows read, and the "Showing N of TOTAL" line says so. Paging may repeat a row on a tie, deduped on screen.

Checked, not answered in: the same sources.

## 8. What stays
- `assertAthleteUpdateAllowed` and every `requireRole` and access check, in the same order and before any read.
- Audit rows carry field names, never values.
- The decision keys stay blocked while the queue is unread.
- Promote's transaction and its after-commit writes.

## 9. PR b, confirmed now, planned after PR a merges
- Item 7, OBSERVED: `src/server/pilot/attendanceReporting.ts:143`, `ath.active_flag = true` on the by-athlete report. Deleted athletes are left out at `:146`.
- Item 8, OBSERVED: `app/admin/attendance/page.tsx:516`, "Never checked in".
- Item 9, OBSERVED: `page.tsx:76-104`, `fillWeeklyTrendGaps` fills only between the first and last week returned, and the server omits zero weeks (`attendanceReporting.ts:248-299`).
- Item 10, OBSERVED: `app/admin/memberships/page.tsx`, `reloadPrograms` runs only after a program create or edit (`:517`, `:555`), not after a membership write (`:647`, `:678`).
- Item 11, OBSERVED: `memberships/page.tsx:577-584`, `judgeSave` matches athlete, program and active only.

## 10. The GO, and what was built

The answer on the PR was GO, with changes. Recorded here as built:

- Question 1: B. A Reject of a case already imported goes through only when the screen sent `expected_status: 'promoted'`; from any other screen it is a 409. Approve over an imported case stays refused.
- Question 2: A. `shadowReadModels.ts` gains `case_status` and the id tiebreak in its order.
- The coach screen (`components/CoachWorkspace.tsx`) is the second sender of review actions. It now reads `case_status`, sends `expected_status`, shows the server's words on a 409 and reads the queue again, and says "not known" and reads again on a lost answer.
- The gate script (`scripts/pilot-shadow-intake-gate.mjs`) sends `expected_status: 'pending_review'` on both approves. The documents check still comes before the status check.
- Senders, searched again across `apps/web`, `scripts` and `.github`: review action from `app/admin/shadow/page.tsx`, `components/CoachWorkspace.tsx` and `scripts/pilot-shadow-intake-gate.mjs`; athlete update from `app/admin/athletes/page.tsx` only.
- Queue points 3 to 6, upload point 7 and athlete page points 8 to 14 are built as the GO lists them.
- The two new database suites are `src/server/pilot/athleteUpdateStale.pg.test.ts` and `src/server/pilot/intakeReviewDecisionCheck.pg.test.ts`, each with a `test:migrations:` script.

### After review

- Both reviewers' fixes and Overwatch's seven points are in, in one push.
- The lost-upload check compares the stored, cleaned name. The cleaning is now in one shared file, `src/shared/shadowUploadName.ts`, used by the server and the page.
- "Show older" uses `src/lib/showOlderFocus.ts`:
  - it does nothing while any re-read is out;
  - a re-read that starts while it is out drops its page;
  - when it lands, it adds to the rows on screen.
- A new filter says it is being read until its own read lands.
- An approved case with a later event now reads Approved on both screens (question 2, A).
