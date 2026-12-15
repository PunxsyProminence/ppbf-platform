# OFFICE-1 PR b: attendance and memberships (plan)

Lane OFFICE-1, wave 6 brief, items 7 to 11. Also three leftovers from PR a (#2787), as listed in Overwatch's comment on that PR. No migration. No role or gate change. This PR holds the plan only and waits for "OVERWATCH: GO".

Read at origin/main 470ea387 (PR a merged).

## 1. Findings, confirmed in the code

**Item 7. Someone who left the gym mid-period vanishes from the by-athlete report and its file.**
- `src/server/pilot/attendanceReporting.ts:143`: `getOrganizationAttendanceSummary` keeps only `ath.active_flag = true`. An athlete who left drops out even with marks in the period.
- The by-class report keeps them (`:407-418` joins on `deleted_at is null` only). So the two reports disagree.
- The same rows feed the screen (`app/admin/attendance/page.tsx`) and the file (`attendanceByAthleteCsv`, `:328`), through `app/api/pilot/scheduler/attendance-summary/route.ts:189`.
- A coach's reach (`organizationActionableRoster`, `coachAthleteRoster.ts:71`) keeps athletes who left and drops only deleted ones. So a coach also sees them once the query keeps them. The route needs no change.
- The other reader, `app/admin/athletes/page.tsx:382`, only maps a rate per athlete id, so extra rows do it no harm.

**Item 8. "Never checked in".** `app/admin/attendance/page.tsx:516`. The count (`:478`) is athletes with `total_marked === 0`, that is, no mark of any kind.

**Item 9. "Last 8 weeks" drops closed weeks at either end.**
- The server leaves out a week with no marks (`attendanceReporting.ts:243-246`).
- The page fills gaps only between the first and last week it got back (`fillWeeklyTrendGaps`, `page.tsx:76-98`). An empty first or last week is not drawn, so the strip can show fewer than eight weeks under "last 8 weeks".

**Item 10. Program member counts do not change after a membership write.**
- `app/admin/memberships/page.tsx`: `handleCreate` (enrol) and `patch` (end, lapse or bring back) re-read the memberships list (`recheckList`, `settle`).
- They never call `reloadPrograms`, so `active_member_count` (`:757`) stays as first read. Only a program create or archive re-reads it (`:517`, `:555`).

**Item 11. "No need to save again" after a lost answer.**
- `judgeSave` (`memberships/page.tsx:575`) accepts any active row for that athlete and program. It does not check the start date or the scholarship percent typed.
- The server allows one active row per athlete and program: the unique index `idx_program_memberships_one_active`, and a 409 in the route at `:77`.
- So an active row that does not match what was typed is a row that was there before, and this save did not go in.

**Leftover 1. A trailing space after a lost answer that did land.**
- `takeRecord` (`app/admin/athletes/page.tsx:594-598`) compares the typed text as it is.
- "Ann " typed against a saved "Ann" is named as changed by both people, and the form goes on showing an unsaved edit.

**Leftover 2. Approve and Reject on every other case stop while a re-read hangs.**
- `actOnIntakeCase` (`components/CoachWorkspace.tsx:2720`) refuses any press while `intakeActionBusyId` is set.
- It awaits `loadShadowData()` after a lost answer (`:2746`) and after a 409 (`:2756`) with the busy mark still set. That read has no deadline (`:2499`).

**Leftover 3. "The queue could not be read again to check" although it was.**
- `describeUnknown` (`app/admin/shadow/page.tsx:1713-1722`) falls into its `catch` when the one-case read fails.
- It then re-reads the whole queue, but says the same words even when that read worked.

## 2. Fix per item

**Item 7.**
- The query keeps an athlete who is active, or who has a mark in the period (`ath.active_flag = true or agg.athlete_id is not null`). Deleted athletes stay out, as now.
- Each row gets `active_flag`.
- The screen writes "(no longer active)" after the name.
- The file gets one column, "Active", reading Yes or No. Its other columns stay as they are.
- An athlete who left and has no mark in the period stays out, as now. A coach's narrowing is unchanged.

**Item 8.** The words become "Never marked".

**Item 9.**
- The server returns all eight weeks, using `generate_series` over the same window it uses today, the eight full weeks before this one. A week with no marks comes back with zero counts and a blank rate, never 0%, so the module's rule (no data is not 0%) holds.
- The page draws all eight. An empty week reads "Week of …: 0 marked", with no rate.
- The strip stays hidden when no week has a mark, as today.
- `fillWeeklyTrendGaps` goes. The doc comment is updated.

**Item 10.**
- After an enrol or a row change that is known saved, or settled by a list read, the programs are read again too, so the counts follow.
- If that read fails, the counts stay as they were, and one line says they may be out of date.

**Item 11.**
- After a lost answer, "No need to save again" only when the active row also has the start date and the scholarship percent typed.
- When an active row is there with other values, the page says: "Not saved: the list shows <name> already active in <program>, started <date>, <n>% scholarship. Change that row if needed." The date goes through `src/lib/gymTime.ts`.
- The form keeps what was typed.

**Leftover 1.**
- `takeRecord` compares the trimmed text.
- A field whose trimmed text equals the record takes the record's value, so the form shows no unsaved edit.
- The other fields behave as today.

**Leftover 2.**
- The busy mark is cleared before the re-read, so the other cases can be acted on.
- The case just acted on is held in a set of cases whose state is not known. Its buttons are not drawn, and the card says "Checking…".
- When the re-read lands, the hold ends and the card shows the case as read. If the re-read fails, the hold stays and the card says to reload.
- The deadline on the action itself (PR a) is unchanged.

**Leftover 3.**
- When the one-case read fails and the full re-read works:
  - If the case is in what it read, the page says `recordSays` for it.
  - If not, it says "It is not known whether this went through. The queue was read again, and this case is not in the part read."
- Today's words stay only when both reads fail.

## 3. Files

- `apps/web/src/server/pilot/attendanceReporting.ts` (items 7, 9), and `attendanceReporting.test.ts`, `attendanceReporting.pg.test.ts`
- `apps/web/app/admin/attendance/page.tsx` (items 7, 8, 9), and `page.test.tsx`
- `apps/web/app/admin/memberships/page.tsx` (items 10, 11), and `page.test.tsx`
- `apps/web/app/admin/athletes/page.tsx` (leftover 1), and `page.test.tsx`
- `apps/web/components/CoachWorkspace.tsx` (leftover 2), and `coachWorkspaceHonesty.test.tsx`
- `apps/web/app/admin/shadow/page.tsx` (leftover 3), and `page.test.tsx`

`app/api/pilot/scheduler/attendance-summary/route.ts` does not change: the new field passes through it.

## 4. Tests

Each test fails against origin/main's source first. The database tests run on the real database, as the brief asks for item 7.

| Item | Test |
|---|---|
| 7 | pg: an athlete with a mark in the period who then left is in the by-athlete summary with `active_flag: false`; one who left with no mark is not; a deleted one is not. Unit: the file has the Active column, and the screen shows "(no longer active)" |
| 8 | the tile reads "Never marked" |
| 9 | pg: a window whose first and last weeks have no marks returns eight weeks, the empty ones with zero and a blank rate. Page: eight bars, the empty ones "0 marked" |
| 10 | after an enrol, an end and a bring-back, the programs are read again and the count changes |
| 11 | a lost answer, with an active row whose start date or percent differs, does not say "No need to save again"; the matching row still does |
| L1 | a lost answer that did land, with "Ann " typed: no field named as changed by both, and "Nothing To Save" |
| L2 | while the re-read after a lost answer hangs, Approve on another case still sends; the case just acted on shows no buttons |
| L3 | the one-case read fails and the queue read works: the words say what the list shows for the case, or that it is not in the part read |

## 5. Size

About 130 lines outside tests, by part:
- attendance server, about 35
- attendance page, about 20
- memberships, about 25
- the three leftovers, about 45
- comments

This is under the 400 split line. PR a's estimate ran far over because points were added after the plan, so I will report the real count before READY.

## 6. Reviewer

One fresh-context reviewer, on the fixes against these findings. It also reads the coach screen change for who may act.

## 7. What stays

- Who may read the reports. The route's roles and the coach's reach are unchanged.
- Deleted athletes stay out of every report.
- A rate is blank when there is nothing to count, never 0%.
- No free text goes in the report file.
- The unique active membership rule.

## 8. Questions

None. Two choices to check in the GO:
- Item 7's file gets a new "Active" column rather than a mark in the name cell. A spreadsheet can then filter on it.
- Item 9 zero-fills on the server, not in the page, so the week boundaries come from one clock, the database's, as today.

## 9. Changes from the GO

Overwatch's GO changed the plan as follows; the build follows these.

- Item 7: an athlete who left is kept only when a period is asked for (`since`, `from` or `to`). Without one, the answer is as before, so the page does not change for this item and shows no "(no longer active)". The file's column is last, named "Active now".
- Item 8: the line under the page title changes too.
- Item 9: weeks are the gym's (Monday to Sunday in `GYM_TIME_ZONE`), for the eight weeks and the classes in them. The dashed look stays for an empty week.
- Item 10: the programs read is numbered, and an answer without a list leaves the programs on screen.
- Item 11: uses `isSavedRow`, and says "Not saved as typed".
- Leftover 2: the busy mark is cleared only while it is still this case's. The queue read has its own 15 seconds, says whether it was read, and does not wait for the notes. Only a queue read that started after the loss ends the hold; an older one neither ends it nor repaints the case.
- Leftover 3: uses the rows `refreshBackendQueue()` returns.
