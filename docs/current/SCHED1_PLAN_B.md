# SCHED-1 PR b plan: the schedule page keeps today, a refused withdraw re-reads, the family sees which coach took the request (20A-F3, 20A-F4, 20A-F1)

Read-only plan. Nothing is built before "OVERWATCH: GO". Re-read at origin/main `470537d` (PR a, #2581, merged).

Source of the findings: the lane brief (outside review REVIEW-3P round 20). The round file is not on main (see
`SCHED1_PLAN_A.md`), so each finding below was checked against the code only. All three were first confirmed at
`158730c` (`SCHED1_PLAN_A.md`, "Later PRs") and are re-confirmed here at the new main.

## Findings at origin/main 470537d

### 20A-F3: CONFIRMED, not fixed
- `apps/web/app/schedule/page.tsx:480-482`: `nowMs` is read once when the page opens ("Read once, so a render never
  asks the clock").
- `:939` `const today = gymDayIso(nowMs)`. Everything "today" hangs off it:
  - the family's "no class today" line (`:945-948`);
  - the family check-in (`familyCanCheckIn`, `:953-960`) and the "not registered for this class" line (`:1719-1720`);
  - the staff "open class screen" link (`opensClassScreen`, `:1008-1012`);
  - `classIsUpcoming` (`:981-984`) also measures "ended" from `nowMs`.
- Nothing moves it:
  - the re-read after an action (`:882`) and "Check again" (`:1290`) both call `loadSchedulerState`. That reads
    `Date.now()` for its own auto-pick (`:560`) but never touches `nowMs`;
  - only a coach's page re-reads on a return (`:670-680`, REREAD-2), and that re-read does not reset `nowMs`
    either.
- The page already has a moving 15-second clock, `cancelClockMs` (`:486-490`). After PR a, Register, Cancel and
  the stale-request line use it (`:975`, `:993`, `:1833`, `:1898`). "Today" and "upcoming" are the only readers
  left on the frozen one.
- The family's auto-picked class is kept across reads: `setSelectedClassId((current) => current || firstClassId)`
  (`:579`). So even once "today" moves, a page opened last night keeps last night's class selected.
- The server is right already: family check-in compares against the live gym day (`route.ts:1605`).

### 20A-F4: CONFIRMED, not fixed
- `page.tsx:817-831`: a refusal shows the server's words and returns. The only re-read on that path is for
  `cancel_registration` (`:829`, added by PR a).
- Withdraw refusals the screen can meet with a stale row: `route.ts:1507` and `:1519` (the request is gone or out
  of reach), `:1526` and `:1537` (already resolved by an admin, or by a race). After any of them the row still says
  Pending and still offers Withdraw (`page.tsx:1906-1923`).

### 20A-F1: CONFIRMED, not fixed
- `route.ts:579-600`: `familyCoachingRequest` drops `assigned_coach_account_id`. That is right: no account id
  reaches a family (an account id is usually a login email, `page.tsx:45-51`). But it sends no name in its place.
- `page.tsx:1899-1901` prints the coach only when `assigned_coach_account_id` is present. A family reader never has
  it, so an approved request never says who took it.
- Ruling: OD-2026-10-06-025 ruling 2, "Show coach name, hide ID": "athletes and parents see the assigning coach's
  display name, never the internal account id."

## The fix

### 20A-F3: one moving clock for "today" (page.tsx only)
1. `nowMs` goes. "Today" and "upcoming" read the page's moving clock, `cancelClockMs`. It is renamed `clockMs`
   only if the diff stays small; otherwise the name is kept and its comment updated.
2. The clock jumps to `Date.now()` in three places:
   - at the start of every schedule read (`loadSchedulerState`), which covers "Check again" and the re-read after
     an action;
   - on a return to the page (`visibilitychange` to visible, and `focus`), for every role. This is the clock only,
     no network read: REREAD-2 kept a family's page from making an extra read on a return (`:670-674`). See
     QUESTION Q1;
   - on the existing 15-second tick.
3. **The family's auto-picked class follows the day.** The page remembers which class it picked itself and for
   which gym day. When the gym day changes, and the selection is still that auto-pick, it picks again from the
   classes it holds, by the same rule as `:556-579`. A class the family chose themselves is never replaced. Staff
   selection is unchanged.

### 20A-F4: re-read after a refused withdraw (page.tsx only)
- The refusal branch re-reads quietly for `withdraw_coaching_request` too, as it already does for
  `cancel_registration`. The server's words stay on screen, and the row then shows what is true now: Approved,
  Declined, Withdrawn, or gone. The Withdraw button goes with the pending status.
- Not widened to every refusal. A hold refusal's detail panel and the class-plan refusal keep their behaviour.

### 20A-F1: the coach's display name for the family (route.ts, schedulerDb.ts, page.tsx)
- **Server.** A new read, `listCoachDisplayNames(organizationId, accountIds)` in `schedulerDb.ts`.
  - It is the existing family pattern (`familyGoals.ts:84-104`, `athleteCoachMessages.ts:69`):
    `pilot.accounts.login_email` plus `storedStaffNameSql(...)`, the gym-typed name. The typed name counts only
    while the account holds an active staff membership in this organization and is not deleted. Both go through
    `coachDisplayNameFor` (`src/shared/coachDisplayName.ts:90-96`).
  - The result is "Coach <name>", or "Your coach" when neither the typed name nor the login names anybody.
- **GET.** For a family reader only, `familyCoachingRequest` gains `assigned_coach_name: string | null`.
  - It is the name when the request is `approved` and has a coach, otherwise `null`.
  - The account id and the login email still never leave the server. The lookup runs once per read, only for the
    approved rows the reader can already see.
- **Staff.** Staff rows are unchanged; they keep `assigned_coach_account_id` and the page's own `staffName`.
- **Page.** The request line prints `assigned_coach_name` when the server sent it, and
  `staffName(assigned_coach_account_id)` for staff as today.
- **Who sees it.** Every family reader who can already see the request: a parent, an adult athlete, and a minor
  athlete. Ruling 2 covers "athletes and parents". Reach is unchanged.
- **A coach who has since left the gym** is named from their login, as `familyGoals` and `athleteCoachMessages` do
  now. The typed name stops at the end of their membership.

## Allowlist (from the brief)
- **Changed:**
  - `apps/web/app/schedule/page.tsx`;
  - `apps/web/app/api/pilot/scheduler/route.ts`;
  - `apps/web/src/server/pilot/schedulerDb.ts`;
  - their tests.
- **One possible extra line:** in `apps/web/src/server/pilot/apiRouteInventory.json`, the GET notes would say
  that family coaching requests carry the coach's display name, never the id. It is a shared add-a-line file
  (#2587 also touches it), so origin/main is merged in before READY. It is dropped if Overwatch prefers.
- **Not touched:**
  - `AthleteWorkspace.tsx`: none of these three findings is in its class-registration hunk;
  - every open lane's files;
  - no migration, no new status value, no new audit row.

## Rules that stay
- Who may register, request, approve, withdraw or check in is unchanged.
- Approval stays admin only.
- Youth rules are unchanged.
- No new warnings or blocks. No AI.
- No account id or email reaches a family reader. The new field is a display name built on the server.

## Named test (pass/fail)
- From `apps/web`: `npx jest app/schedule/scheduleTodayAndRequests.test.tsx
  app/api/pilot/scheduler/coachingRequestCoachName.test.ts`
- **`scheduleTodayAndRequests.test.tsx` (new), with fake timers:**
  - A family page opened at 23:58 gym time is still open after midnight: once the clock moves, today's class is the
    selected one and "I'm here" is offered for it, not for last night's.
  - The same after a return to the page (`visibilitychange`), with no extra network read for the family.
  - The same after "Check again".
  - A class the family picked themselves is kept across midnight.
  - A refused withdraw keeps the server's words and re-reads. The row then says Approved, with no Withdraw.
  - An approved request shows the coach name the server sent, and no email or id anywhere on the screen.
  - Staff still see `staffName`.
- **`coachingRequestCoachName.test.ts` (new):**
  - The family projection carries `assigned_coach_name` for an approved row and `null` for pending, declined and
    withdrawn. Its key list is exact: no `assigned_coach_account_id`, no email.
  - Staff rows are byte-for-byte as before.
  - The lookup is not called when no approved row is visible.
- **Real database** (`schedulerCancelClass.pg.test.ts`, one new describe):
  - The typed name is used.
  - The login is the fallback.
  - A coach whose membership is in another organization, or inactive, is not named by the typed name.
  - A role login ("coach@") reads "Your coach".
- **Negative control:** every new case is run against origin/main's source and must fail there. Absence assertions
  get a mutation that makes them bite.

## Size
- About 110 changed lines outside tests: page about 50, route about 20, schedulerDb about 35, inventory 1-2.
- Tests about 400.
