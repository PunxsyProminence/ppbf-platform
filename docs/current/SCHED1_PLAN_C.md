# SCHED-1 PR c plan: an approved coaching request becomes a session at a time (22B-F1)

Read-only plan. Nothing is built before "OVERWATCH: GO" and an answer to the QUESTION below. Re-read at origin/main
`fb5bbcd`, after PR a (#2581) and PR b (#2594) merged. The brief: "approval sets no time and creates no session.
Approval stays admin only ... post the options as a QUESTION FOR App Overwatch before building it."

## Finding at origin/main fb5bbcd

### 22B-F1: CONFIRMED, not fixed
- **What approval writes.** `resolveSchedulerCoachingRequest` (`apps/web/src/server/pilot/schedulerDb.ts:813-831`)
  sets only `status`, `assigned_coach_account_id` and `updated_at`, on a compare-and-set against `'pending'`.
- **The route.** `review_coaching_request` (`apps/web/app/api/pilot/scheduler/route.ts:1419-1516`):
  - is org admin only (`:1427-1429`, "Owner policy (2026-08-14)": a request "creates a private adult-to-minor
    coaching arrangement");
  - requires a named active coach who reaches the athlete (`:1449-1475`);
  - writes one audit row (`:1495-1515`).
  - It takes no time and creates no class or registration.
- **The table.** `pilot.scheduler_coaching_requests` (`infra/azure/pilot_slice_postgres.sql:647-663`; status set
  widened by `pilot_slice_postgres_scheduler_coaching_request_withdrawn_migration.sql:35`) holds the family's
  `preferred_at` and nothing else about time. It has no column for an agreed time or a session.
- **The screen.** The admin's "Approve & Assign" (`apps/web/app/schedule/page.tsx:2025-2046`) sends the coach only.
  After approval, nothing appears on anyone's class schedule, so the athlete has nothing to check in to and the coach
  has no register.
- **Rulings.** `docs/current/OWNER_DECISIONS.md` has no ruling on what approval schedules. A search for "coaching
  request" finds only OD-2026-10-19-011, the family's withdraw.

## What stays, whatever the answer
- Approval stays org admin only, with the named-coach checks as they are.
- Who may register, check in, review or cancel is unchanged, and so are the youth rules. A booking the admin makes
  for a minor carries the parent-review state any staff booking gets today (`route.ts:1186-1187`: reviewed only when
  a parent books).
- No new warnings or blocks. An all-training hold already refuses a registration (`schedulerDb.ts:486-487`); see
  Q2. No AI.
- No account id or email reaches a family (PR b's display-name rule).

## QUESTION FOR App Overwatch

### Q1: what should approving a coaching request do?

**A (Recommended): book a private session on the class schedule. No migration.**
- The admin's approve form gains a start time (defaulting to the family's preferred time), a length (default
  60 minutes) and a location. The location is required, as on the class form, which has no default
  (`page.tsx:461`, `:1452-1461`).
- In one transaction with the existing compare-and-set, the server:
  - creates a class: "Private session", the assigned coach, capacity 1, the location given;
  - registers the athlete through the same rules `register_class` uses: training hold, capacity, ended class;
  - records the class id in the approval's existing audit row.
- A start in the past is refused.
- Afterwards:
  - the family sees the session in their schedule and on the athlete's "Your sessions";
  - they can check in on the day and cancel before it starts (PR a);
  - the coach sees it as a class they run and takes the register.
- **Limitation:** the request row itself still reads "Approved | Coach <name>". The link to the session lives only in
  the audit row, so the request line cannot show the session's time.
- **Size:** about 250 lines outside tests: schedulerDb, route, page and one inventory line.

**B: as A, plus a link column on the request. MIGRATION.**
- `class_id` is added to `pilot.scheduler_coaching_requests`, a nullable column, plus the migration runner wiring.
- The request line can then read "Approved: Tue 15 Dec, 6:00 pm with Coach <name>". A cancelled session can be told
  apart from a live one.
- **Size:** about 330 lines plus the migration. Shared registration files (`apply-migrations.yml`,
  `migrationDispatchCoverage.test.ts`) are touched.

**C: approval confirms the family's preferred time. No data change.**
- Approval means "at the time you asked". Every reader's line reads "Approved for <preferred time> | Coach <name>".
- No class is created, so there is no check-in and no register for it.
- An admin who cannot meet that time declines, and the family asks again.
- **Size:** about 40 lines.

**D: leave approval as it is, and say so.**
- The line reads "Approved | Coach <name>. Your coach will arrange the time with you."
- **Size:** about 10 lines. The finding stays open as a known gap.

### Q2 (only for A or B): what happens when the athlete is under an all-training hold when the admin approves?
- **A (Recommended): refuse the approval, with the hold's words.** That is the same refusal `register_class` gives
  (`schedulerDb.ts:486-487`), and the request stays pending. Nothing new is blocked: the booking the approval makes
  is refused exactly as a direct booking would be.
- **B: approve without booking.** The request reads Approved, and the admin books the session later from the class
  schedule.

## Named test (for A; adjusted to the answer)
- **New test:** `app/api/pilot/scheduler/coachingRequestApproveBooks.test.ts`, route level.
  - Approval with a time and a location creates one class and one registration, and writes one audit row that
    names the class.
  - A past time is refused.
  - A hold refuses the approval, and the request stays pending.
  - Decline creates nothing.
  - A coach still cannot approve.
- **Real database:** a describe in `schedulerCancelClass.pg.test.ts`.
  - The approval, the class and the registration commit together or not at all.
  - A race with a withdraw leaves no orphan class.
- **Page:** `app/schedule/coachingRequestApprove.test.tsx`. The approve form sends the time, the length and the
  location; the family then sees the session.
- **Negative control** against origin/main's source, with mutations for absence checks.

## Size
- A: about 250 lines outside tests. B: about 330 plus a migration. C: about 40. D: about 10.
