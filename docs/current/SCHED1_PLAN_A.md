# SCHED-1 PR a plan: an athlete cancels their own class registration; no registration for a class that has ended (22A-F1, 20A-F2)

Read-only plan. Nothing is built before "OVERWATCH: GO". Re-read at origin/main `158730c`.

Source of the findings: the lane brief (outside review REVIEW-3P rounds 20, 22 and 23). The round files it names
(`reviews/third-party/ROUND-20-2026-12-10.md`, `ROUND-22-2026-12-11.md`, `ROUND-23-2026-12-11.md`) are not on main
and a code search of the repository finds them nowhere, so each finding below was checked against the code only.

## Findings at origin/main

### 22A-F1 (= 18A-F1 = 12B-F12): CONFIRMED, not fixed
- `apps/web/app/api/pilot/scheduler/route.ts:64-75`: the actions are create_class, cover_class, cancel_class,
  restore_class, register_class, parent_review_registration, request_coaching, review_coaching_request,
  withdraw_coaching_request, attendance_checkin, bulk_attendance_checkin. None takes a registration away.
- `apps/web/src/server/pilot/schedulerDb.ts`: no statement sets a registration's status to `'cancelled'`. The only
  registration writes are the insert (`:515-536`) and the parent-review mark (`:563-571`).
- `apps/web/components/AthleteWorkspace.tsx:683-702` ("Your sessions") lists the athlete's bookings with no control;
  the comment at `:545` says the view "books nothing".
- `apps/web/app/schedule/page.tsx:1801-1828` lists registrations with only the parent-review control.
- No migration and no new status value are needed (OBSERVED):
  - `'cancelled'` is already allowed by the check constraint (`infra/azure/pilot_slice_postgres.sql:629`,
    `pilot_slice_postgres_scheduler_tables_migration.sql:41`) and by the type (`schedulerDb.ts:41`).
  - The unique index `idx_scheduler_registrations_unique_active` excludes cancelled rows
    (`pilot_slice_postgres_scheduler_registration_race_migration.sql:6-8`), so the athlete can register again later.
- Every reader already reads a cancelled row as not booked (OBSERVED):
  - The server readers count only `status = 'registered'`: `attendanceReporting.ts:126,157,209,281,416`,
    `admin/export/roster/route.ts:117`, `schedulerDb.ts:374,506,710,898,1041,1060`.
  - The client readers skip it: `schedule/page.tsx:563,895,958` (the record line already reads "Registration
    cancelled", `:124`), `AthleteWorkspace.tsx:596`, `AthleteImHere.tsx:144,164`, `ParentHub.tsx:1359`,
    `coach/test-day/page.tsx:67`.

### 20A-F2 (= 12B-F6, 18A-F3): CONFIRMED on the server; the screen hides it, but against a clock that stops
- Server: `registerForClassTransactionally` reads only `capacity, status` (`schedulerDb.ts:459-465`), and
  register_class (`route.ts:1095-1212`) checks no time. A registration for a class that has ended is written.
- Screen: `canRegisterFor` (`schedule/page.tsx:961-965`) hides Register once `end_at < nowMs`. But `nowMs` is read
  once when the page opens (`:477`), so a page left open keeps offering Register after the class ends.
  `AthleteImHere.tsx:154-174` offers Register only for today's classes that have not ended. That file is held by
  REREAD-3 and is not touched here; the server refusal covers it too.

## The fix

### 22A-F1: a new action, `cancel_registration`
1. **Who may cancel.** QUESTION 1 below asks this. I plan to build the recommended option:
   - An athlete may cancel their own registration: `registration.athlete_id` must be the athlete's own id, through
     the same `assertCanActOnAthlete` athlete arm register_class uses (`route.ts:342-355`), live-row check included.
   - A guardian may cancel their linked child's registration, through the same guardian arm (`route.ts:357-360`).
   - Coaches and admins get no cancel here. Today none of them can cancel a registration either; that stays as it is.
2. **What the server checks, in order:**
   - `registration_id` is required.
   - The registration is read with `getSchedulerRegistrationById`. A deleted athlete's registration is already
     excluded there.
   - A missing id and another family's id get the same `hiddenNotFound()`. This is the pattern
     parent_review_registration uses at `route.ts:1226-1240`, so a refusal does not confirm that an id is real.
   - Only a `registered` or `waitlisted` registration can be cancelled. A cancelled one is refused: "This
     registration is already cancelled."
3. **The write** is a new `cancelSchedulerRegistration` in `schedulerDb.ts`, inside `withTransaction`:
   - It locks the class row `for update`, the same lock register_class and cancel_class take.
   - A cancelled class is refused with "This class was cancelled." (409).
   - The class must not have started yet. This is checked on the database clock in the same statement
     (`start_at > now()`), as `cancelSchedulerClass` does at `schedulerDb.ts:342`. Otherwise it is refused: "This
     class has already started." (409).
   - The update is a compare-and-set:
     `set status = 'cancelled' where status in ('registered','waitlisted')`. A second tap or a race matches no row
     and gets the "already cancelled" answer.
   - What happens to the freed seat is QUESTION 2.
4. **Audit.** One audit row is written through `auditSchedulerEvent`:
   - `event_type 'update'`, `entity_type 'scheduler_registration'`.
   - `details { action: 'class_registration_cancelled', athlete_id, class_id }`, `shadow_mirror: false`.
   - This is the same shape as `coaching_request_withdrawn` (`route.ts:1424-1436`). It is a new row only; no
     existing row changes.
5. **GET.** The family registration projection (`familyRegistration`, `route.ts:534-546`) gains one boolean,
   `can_cancel`. It says whether cancel_registration would accept the row from this reader at the time of the read,
   the same idea as `can_withdraw` (`route.ts:556-558`). No other field is added, and staff rows are unchanged.
6. **Screens.** Both use a second press to confirm, as Withdraw request does:
   - `schedule/page.tsx`, the records list (`:1801-1828`): "Cancel registration" on a row with `can_cancel`. It is
     hidden once the class starts, using the page's moving 15-second clock (`cancelClockMs`, `:481`).
   - `AthleteWorkspace.tsx`, "Your sessions" (`:683-702`, the schedule-tab hunk only): "Cancel" on a booked row
     whose class has not started. On an answer, success or refusal, the list is read again. A refusal shows the
     server's words.
   - Removed action: none. Added action: Cancel registration (named here per the kernel's UI rule 3).

### 20A-F2: refuse a class that has ended
- `registerForClassTransactionally` also reads `end_at <= now()` under the same lock. An ended class returns a new
  outcome, `class_ended`, and the route answers 409 "This class has ended."
- The check runs after the training-hold check, so every attempt that records a hold evaluation today still records
  it (`route.ts:1161-1196`). It runs before the duplicate and capacity checks.
- A class that is running but has not ended can still be registered for, as today.
- Screen: `canRegisterFor` measures "ended" with the moving `cancelClockMs` instead of the frozen `nowMs`, so
  Register leaves a class within 15 seconds of its end.

### What stays the same
- Who may register, approve, review or check in.
- Youth rules: the parent-review step is untouched. A cancelled self-registration keeps its "Parent reviewed" line
  as today.
- Holds, capacity counting and the family field projection, apart from the one new boolean.
- No new warning or block beyond the ended-class refusal (and the cancel's own refusals). No AI. No migration.

## File allowlist
- `apps/web/app/api/pilot/scheduler/route.ts`
- `apps/web/src/server/pilot/schedulerDb.ts`
- `apps/web/app/schedule/page.tsx`
- `apps/web/components/AthleteWorkspace.tsx`, the `AthleteScheduleView` hunk (`:540-729`) only.
- Tests:
  - New: `apps/web/app/api/pilot/scheduler/registrationCancel.test.ts`, `apps/web/app/schedule/registrationCancel.test.tsx`.
  - Cases added to: `apps/web/src/server/pilot/schedulerCancelClass.pg.test.ts` (found by the discovery runner, so no
    package.json line), `apps/web/components/athleteScheduleTab.test.tsx`.
- `apps/web/src/server/pilot/apiRouteInventory.json`: one edit, the POST notes line names the new action. This is a
  shared add-a-line file; origin/main is merged in before READY. #2575 also touches it.

## Collisions (checked 2026-12-11 against every open PR's file list)
- Only #2575 shares a file: `apiRouteInventory.json`, a shared registration file.
- No open PR touches `scheduler/route.ts`, `schedulerDb.ts`, `app/schedule/` or `AthleteWorkspace.tsx`.
- COACHREVIEWS-1 (#2580) plans an `AthleteWorkspace.tsx` hunk at "Your Last Sessions" (~3845). REREAD-3 holds ~1150.
  Mine is 540-729; I touch only that hunk and merge origin/main in before READY.

## Named test (pass/fail)
From `apps/web`:

```bash
npx jest app/api/pilot/scheduler/registrationCancel.test.ts app/schedule/registrationCancel.test.tsx
```

- **Route.** An athlete cancels their own registration, registered or waitlisted, before the start. Each of these is
  refused:
  - another athlete's registration (the same 404 as a made-up id);
  - a guardian's cancel of a child not theirs;
  - a coach or admin;
  - an already-cancelled row;
  - a started class;
  - a cancelled class.
  - register_class on an ended class answers 409 "This class has ended."
  - The audit row is written once, and only on success.
  - The GET family row carries `can_cancel` and nothing new besides.
- **Screens.**
  - Cancel shows on the athlete's own booked, not-started rows and needs a second press.
  - It is gone once the class starts.
  - Register is gone once a class ends while the page stays open.
  - A refusal re-reads the list.
- **Negative control.** The same cases run against origin/main's source and fail. Recorded in the build PR.
- **Real database (not runnable in this container, which has no Postgres).** The pg cases cover:
  - the cancel's compare-and-set and its `start_at > now()`;
  - the ended-class refusal under the row lock;
  - that a cancelled row frees the unique index so the athlete can register again.
  - These run in CI's migration-suite gate and are marked UNVERIFIED locally.

## Size
- About 280 changed lines outside tests: route about 90, schedulerDb about 80 (about 30 more if QUESTION 2 = A),
  page about 50, AthleteWorkspace about 60, inventory 1.
- About 400 in tests.
- MIGRATIONS: NONE.

## Later PRs (each its own draft PR and plan after the previous one merges; checked now at origin/main)
- **20A-F3: CONFIRMED.**
  - The page's "today" is `gymDayIso(nowMs)` (`schedule/page.tsx:930`), with `nowMs` read once at open (`:477`).
  - Family check-in (`:944-951`) and the today-only control (`:1708-1709`) use that stale day.
  - Neither "Check again" (`:1279`) nor the re-read after an action (`:873`) resets it.
  - Only a coach's page re-reads on return (`:670-676`).
  - The server's check (`route.ts:1489`) already uses the live clock.
- **20A-F4: CONFIRMED.**
  - A refused action returns at `schedule/page.tsx:811-822` without re-reading.
  - So after a withdraw refused at `route.ts:1409-1411` or `:1420-1421`, the stale pending row and its Withdraw
    button stay.
- **20A-F1: CONFIRMED.**
  - `familyCoachingRequest` (`route.ts:548-568`) drops `assigned_coach_account_id`, which is right: no id to a
    family.
  - It sends no name instead, so the coach line (`schedule/page.tsx:1856-1858`) never shows for a family.
  - Fix in PR b: a server-derived coach display name, never the id or email (OD-2026-10-06-025 ruling 2).
- **22B-F1: CONFIRMED.**
  - Approval sets only `status` and `assigned_coach_account_id` (`schedulerDb.ts:635-643`). Nothing ties it to a
    time or a class.
  - Admin only stays (`route.ts:1283-1292`).
  - PR c opens with the options as QUESTION FOR App Overwatch before any build.

## Questions
Both are in the PR body in the official form.
