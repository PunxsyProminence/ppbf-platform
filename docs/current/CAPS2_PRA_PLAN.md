# CAPS-2 PR a plan: the office pages (App build lane, 2026-12-14)

Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO". Brief: CAPS-2 in `docs/lane-briefs/WAVE5_2026-12-14.md` (branch `overwatch/lane-briefs`, commit 6a20bcea). Rule for the whole job (App Overwatch, 2026-12-11): filter before you cut, and where a cut still hides work, give a way to see older rows.

All paths are under `apps/web`. Checked at origin/main `5e820212`. No migration. No role, gate or permission change.

## Findings at origin/main

| # | Finding | At main? | Where (OBSERVED) |
|---|---|---|---|
| 1 | 9B-F1: Safety Review reads the newest 201 violations of any status, then keeps the open ones | Confirmed | `src/server/pilot/safetyReview.ts:170` reads `{ limit: VIOLATION_ROLLUP_READ_LIMIT + 1 }`; `:182-183` cut to 200; `:199-200` filter to `OPEN_VIOLATION_STATUSES` after the cut; `:77-91` the comment that calls it "a separate product decision" (:85); `compliance.ts:579-587` has a single `status` filter and no list; `:639` `order by created_at desc limit` |
| 2 | 9A-F2 / 14F-F5: a person's sessions past the newest 200 cannot be corrected | Confirmed | `src/server/pilot/floorHours.ts:262-306` (`limit $4` at :282, count at :287-296); `app/api/pilot/admin/floor-hours/route.ts:40-42`; `app/admin/floor-hours/page.tsx:421-426` says "cannot be corrected from this screen" |

Nothing in the two has merged since the brief (`git log` on the five files shows only an unrelated LIVESESS-1 commit touching none of them). Neither is ruled: searched `docs/current/OWNER_DECISIONS.md` for safety review, floor hours, 200, cursor, older rows; nothing covers either.

## Item 1: open violations older than the newest 200

**Fix.** `getOrganizationViolations` gets one new optional filter, `statuses?: readonly ComplianceViolation['status'][]`, which adds `and status = any($n::text[])`. `getOrganizationSafetyReview` passes `COMPLIANCE_VIOLATION_OPEN_STATUSES` (the module's own definition of open, `compliance.ts:496`) and `limit: 201`, and drops its own status filter (`OPEN_VIOLATION_STATUSES`, `safetyReview.ts:160`, used at :199-200). The database cuts the open ones, not all of them.

- `violationsTruncated` now means: the gym has more than 200 OPEN violations. `violationsReadLimit` stays 200. The names stay because `components/GymOfficeSafetyStrip.tsx` (not mine) reads `violationsTruncated`; its text "N in the latest read" stays true.
- The page's warning and its "Nothing open in what this page could read" sentence speak of open violations only: "The 200 most recently filed open compliance violations are listed. This gym has more open than that, so an older open one is not shown here. Check the compliance register for the full picture." (`app/admin/safety-review/page.tsx:105-111, 205-226, 254-263`.) The header sentence (:207-212 comment, :213-217 text) is updated to match. No new warning: it is the existing one, narrower and now true.
- The `safetyReview.ts:77-91` comment (and the module header :24-28) is rewritten: filter first, then cut.

**Every other caller of `getOrganizationViolations`, and why its answer does not change** (the new filter is absent from them, so their SQL text and parameters are byte-for-byte as now):
1. `app/api/pilot/compliance/violations/route.ts:56` (admin, coach): passes `athleteId`, a single `status` string, `limit`, `athleteIds`. Does not pass `statuses`. Unchanged.
2. `src/server/pilot/coachIntelligence.ts:250`: only a comment names it; the digest runs its own query. Unchanged.
3. Tests: `compliance.test.ts:19, 441-494` (SQL shape; I add a case and the old cases stay), `boardRoleBoundaries.test.ts:35` (a mock), `deletionScopeB.pg.test.ts:105, 764` (athleteIds only).
The deleted-athlete rule (`status in open or athlete not deleted`, `compliance.ts:609-610`) is untouched: an open violation of a deleted athlete still shows to the admin, as now.

**What it takes off the screen / what it makes the server do.** No new read. The one existing read becomes a narrower query: same 201-row ceiling, fewer rows to sort and send; nothing leaves the screen while it runs or fails (the page's own loading and error states are unchanged). No count or badge uses a kept old list here: the page has no stale-list path (a failed read shows "could not be loaded"). `GymOfficeSafetyStrip` shares the endpoint and gets the same, narrower, truer answer.

## Item 2: "Show older" for a person's sessions

**Fix, server.** `listPersonActivities(organizationId, personAccountId, filter)` takes an optional `after: { occurredOn: string; activityId: string }`. Order stays `occurred_on desc, activity_id`. Because the two sort directions differ, the next page is
`and (occurred_on < $5::date or (occurred_on = $5::date and activity_id > $6))`, never an offset. It reads `limit + 1` rows, returns the first 200, and returns `next: { occurred_on, activity_id } | null` taken from the 200th row (null when there was no extra row). `total` stays the counted total for the person and domain filter, never narrowed by the cursor. `person_account_id` stays required and the empty-id refusal stays (`floorHours.ts:260-262`). Both cursor values are bound parameters, validated in the route (`YYYY-MM-DD` and a non-empty string, both or neither, else 400 as other route checks do). The date type parser returns `occurred_on` as `YYYY-MM-DD` already (`db.ts:8-9`), so the cursor round-trips with no timezone step.

A correction or a new session between two reads cannot skip or repeat a row: a cursor names a position in the order, not a count of rows, and the view's effective minutes change but never `occurred_on` or `activity_id`. A new session older than the cursor appears on a later page; a newer one lands before the cursor and is seen on the first read.

**Fix, route.** `app/api/pilot/admin/floor-hours/route.ts` GET reads `before_occurred_on` and `before_activity_id`, passes them through, and returns `activities: { rows, total, limit, next }`. Admin-only gate, the person parameter and the adjustments read are untouched. `activity_domain` is passed through the cursor read (the brief says "activity type"; the code's filter is `activity_domain`, and `activity_type` is a column in the row, not a filter).

**Fix, page** (`app/admin/floor-hours/page.tsx`).
- "Show older" button under the list when `next` is not null, using the existing button classes. Each click reads the next 200 by the cursor and appends them, skipping any `activity_id` already shown. The sentence at :421-426 becomes "Showing N of TOTAL sessions, newest first." plus the button, and no longer says "cannot be corrected from this screen". When all are shown it says nothing.
- A token (the person, plus a counter raised on every person change or reload) is checked when an older read lands. An answer for a person who is no longer open, or an older read overtaken by a re-read, is dropped, success or failure, like the existing `openRef` rule. The button is disabled while an older read is out, and the person cannot be changed while a correction is out (existing).
- After a correction the rows already shown stay shown: the page re-reads from the newest by cursor, page by page, until it has covered as many rows as were on screen, and replaces the list with the fresh rows (the view computes the minutes; the page does no arithmetic). If any of those reads fails, the old rows stay and a line says "These sessions could not be refreshed after the correction. The minutes shown may be out of date. Reload to read them again." and the count line says the same, so no number reads as current.
- A failed or dropped "Show older" keeps what is shown and says "Older sessions could not be read. Try again." The count line (`Showing N of TOTAL`) and the total are the two numbers that use the kept list; both sit beside that line. A 5xx or dropped connection there is "not known": the page reads again on the next click and says what it shows; only a 4xx is a refusal.

**What it takes off the screen / what it makes the server do.** An older read takes nothing off the screen: the shown rows stay, only the button waits. On failure the old rows and the failure line stay. Server: one per-person query (the cost against the table's indexes, `pilot_activity_log_person_window` among them, is UNVERIFIED; I read no query plan) of 201 rows per click plus the existing count, admin-only, one person only; an older read never runs unless a person is open. A correction now costs up to ceil(shown/200)+1 reads instead of one; with 450 sessions shown that is 3 reads.

## Files (PR a)

`src/server/pilot/safetyReview.ts`, `src/server/pilot/compliance.ts` (the one read function and nothing else; named by the brief as its own module), `src/server/pilot/floorHours.ts`, `app/api/pilot/admin/floor-hours/route.ts`, `app/admin/safety-review/page.tsx`, `app/admin/floor-hours/page.tsx`, `docs/current/CAPS2_PRA_PLAN.md`, `package.json` (one registration line for the new pg suite).
Tests: `src/server/pilot/safetyReview.test.ts`, `src/server/pilot/compliance.test.ts`, `src/server/pilot/floorHours.pg.test.ts` (extended), `src/server/pilot/safetyReviewOpenViolations.pg.test.ts` (new), `src/server/pilot/floorHoursLedgerRead.test.ts`, `app/admin/safety-review/page.test.tsx`, `app/admin/floor-hours/page.test.tsx`, and a route test beside the floor-hours route.

Collision check (20 open PRs at the time of writing, file lists read with `gh api`): none touches any of these files.

## Named test and negative control

Named test: `src/server/pilot/safetyReviewOpenViolations.pg.test.ts` (real database) plus the cases added to `floorHours.pg.test.ts`:
- an open violation older than 200 closed ones is listed, and a closed one is not;
- 450 sessions read in three pages: every row once, in order; also when a session is added, and when one is corrected, between pages;
- two sessions with the same date, split across a page boundary: neither skipped nor repeated;
- one person only; `total` is the same on every page; an empty person id is refused.
Page cases: a late older read for the person before is dropped; a correction keeps the shown rows; a failed older read keeps rows and says so.
Each is run against origin/main's source first and recorded failing.

## Size

About 230 changed lines outside tests (compliance 8, safetyReview 20, safety page 15, floorHours 45, route 30, floor-hours page 110). One PR.

## Reviews

Two fresh-context reviewers: one for the fix and its edge cases; one for roles, readers and other callers (the route gate, `GymOfficeSafetyStrip`, the compliance route, deleted athletes).

## Questions

QUESTION FOR App Overwatch: the correction desk's catch (`app/admin/floor-hours/page.tsx:296-298`) says "Network error -- nothing was recorded" for a dropped reply; the wave rule says a lost reply is never reported as "not saved". Fix it here? Options: (A, recommended) yes, a dropped reply or a 5xx says "It is not known whether the correction was recorded", reads the session's trail and total, and says what the record shows (about 25 lines, same file); (B) leave it for another lane. Checked, not answered in: OWNER_DECISIONS (the "may not have saved" ruling, note 64 item 1, names the pain report first), the CAPS-2 section, the wave 3 "Every lane" and "Every lane, added" lines (they set the rule, not which lane carries this line).
