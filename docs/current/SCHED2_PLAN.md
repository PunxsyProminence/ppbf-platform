# SCHED-2 plan: private sessions on the Schedule (31B-F1, 31B-F2, 31B-F5, 31B-F3)

Lane SCHED-2, wave 2 (App Overwatch brief of 2026-12-12). One PR. Findings from REVIEW-3P round 31, read at main `6cd0b926`; each re-checked at origin/main `6cd0b92` (same commit). The rulings below are App Overwatch's technical rulings from the brief, not Jason's. Paths are under `apps/web/`.

## Findings, checked at origin/main

### 31B-F1: CONFIRMED
- OBSERVED `src/shared/attendanceDefaultClass.ts:39-49`: `defaultStaffAttendanceClassId` filters only cancelled classes; among today's classes the one with distance 0 (running now) wins. A private session is a `scheduler_classes` row with `coaching_request_id` set (`app/api/pilot/scheduler/route.ts:1608-1621`, `schedulerDb.ts:33`), so at 5:55 a 5:00-6:00 private session (distance 0) beats the 6:00 class (distance 5 min).
- OBSERVED `app/schedule/page.tsx:671-673`: staff open on that id, else on `scheduler.classes[0]` (oldest first, which can itself be a private session).
- Fix (ruling: leave private sessions out of the default; they stay in the list):
  - `PickableClass` gains optional `coaching_request_id`; the function drops rows where it is set, before every one of its three steps. Null when nothing else is left.
  - `page.tsx:673`: the staff fallback becomes the first class that is not a private session, else nothing chosen (the picker then reads "Choose a class"). The picker list itself is unchanged (private sessions stay in it).
  - The family default (`familyDefaultClassId`) is not changed: a family only ever reads its own private session (SCHED-1 Q3 (b)), and the finding is about staff.

### 31B-F2: CONFIRMED
- OBSERVED `app/api/pilot/scheduler/route.ts:1616`: every booked session is stored with title `'Private session'`.
- OBSERVED `app/schedule/page.tsx:1778-1782`: the picker option is `{title} ({date})`, no time and no name, so two on one day read the same. The class row (`renderClassRow`, :1183-1192) shows the same title.
- OBSERVED `app/schedule/page.tsx:2053`: the request line reads `Preferred: {preferred_at}` even when approved; the booked time is the class's `start_at`, which can differ (the admin may change it, :1567-1569).
- Fix (ruling: staff only see the athlete's name with the time in the class box; the family's Approved line shows the booked time; no other family and no signed-out screen may receive the name, the title or the time):
  - **Screen only, nothing new on the wire.** The stored title stays `'Private session'`; no server read or payload changes. Staff already receive the class's `coaching_request_id` (`filterStateForActor`, route.ts:796-799 and :809-810: staff get every class unfiltered), the coaching request with its `athlete_id` (:783, :836: a coach reaches every live athlete of the gym, issue #1480), and the athlete list.
  - For a staff role, a private session is labelled `Private session: <athlete name>, <start time>` (time through `formatGymTimeOfDay`) in the picker option, the class row title, and the two "at <class>" lines (:1973, :2032) and the cancel/restore confirm text (:1278, :1286). If the name is not in the athlete list, it reads `athlete name not available` (never an id).
  - A family reader's labels are unchanged (`Private session`).
  - The Coaching Requests line: when approved and the reader holds that request's session (a class whose `coaching_request_id` is the request id; a family holds only its own, route.ts:646-653), it reads `Booked: <start_at>` in place of `Preferred: <preferred_at>`. Otherwise unchanged. This applies to staff too, since they already hold the same class; it changes no reader.
- Signed-out and other-family proof: the public wall's read already omits private sessions (`wallDisplayDb.ts:77-85`); another family's scheduler GET already omits them (`familyClasses`, route.ts:650-653). Because no name is stored or sent, neither can receive one. Tests below pin it.

### 31B-F5: CONFIRMED
- OBSERVED `app/schedule/page.tsx:930-931` and `:993-1000`: when the answer is lost (a gateway page with no `error`, or a thrown fetch), the page says "That did not go through. Check the schedule before trying again." and does not read the schedule again; only cancel and withdraw re-read (:935-937), and only after a real refusal.
- Fix: after an answer that did not come back (neither `ok: true` nor an `error` string, or the fetch threw), `runAction` calls `loadSchedulerState({ quiet: true })` once. This applies to every scheduler action, since they share the same words; for Approve & Assign it brings the approved request and its session onto the page if the approval landed. A quiet read does not clear the error shown (page.tsx:628-629).

### 31B-F3: CONFIRMED
- OBSERVED `app/admin/waiver-status/page.tsx:472`: "It follows training holds and medical clearance only." OBSERVED `app/admin/waiver-status/page.tsx:30-31, :73, :208-213`: Tonight also follows a USA Boxing medical restriction in force (RESTRICT-1).
- Fix: the sentence only: "It follows training holds, medical clearance and medical restrictions only."

## Allowlist (exact)
- `apps/web/src/shared/attendanceDefaultClass.ts`
- `apps/web/src/shared/attendanceDefaultClass.test.ts`
- `apps/web/app/schedule/page.tsx`
- `apps/web/app/schedule/privateSessions.test.tsx` (new)
- `apps/web/app/admin/waiver-status/page.tsx`
- `apps/web/app/admin/waiver-status/page.test.tsx` (one new assertion for the sentence; no test pins it today)
- `apps/web/src/server/pilot/schedulerCancelClass.pg.test.ts` (adds to the existing SCHED-1 Q3 case only)
- `docs/current/SCHED2_PLAN.md` (this file)

None is held by an open PR (checked against every open PR's file list at the time of writing). No server source, route, role, gate, reader, consent rule, audit row or migration changes. MIGRATIONS: NONE.

## Named test (pass/fail)
`cd apps/web && npx jest src/shared/attendanceDefaultClass.test.ts app/schedule/privateSessions.test.tsx app/admin/waiver-status/page.test.tsx` plus `npx jest src/server/pilot/schedulerCancelClass.pg.test.ts` on the test Postgres.
- F1: at 5:55 with a 5:00-6:00 private session and a 6:00 class, the default is the 6:00 class; with only a private session today, no default from it; the private session is still in the picker.
- F2 (page): a coach sees `Private session: <name>, 5:00 PM` in the picker and class row; a parent's own session reads `Private session` with no staff label, and its Approved line reads `Booked: <booked time>`, not the preferred time.
- F2 (pg, extends SCHED-1's Q3 case): the stored title is exactly `Private session`; another family's GET body contains neither the session's class id nor its start time nor the athlete's name; the public wall board contains no row for it.
- F5: a lost answer to Approve & Assign triggers a second GET of the scheduler and the approved request shows; a refusal with an `error` does not add one.
- F3: the new sentence.
- Negative control: the same new cases fail against origin/main's source files (tests unchanged).

## Size
About 70-110 changed lines outside tests (page.tsx most of it). Tests about 250.

## Reviewers
Two fresh-context subagents: (1) the fix against each finding and its edge cases; (2) no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations.

## Questions
None. One point stated, not asked: the paired TV (`loadWallBoard`, `wallDisplayDb.ts:155-178`, device-key only) already lists private sessions as `Private session` with their times, under SCHED-1 Q3 (only the signed-out public wall was ruled out, and staff exposure was kept). This PR stores and sends no name, so it sends the TV nothing new, and it does not change that read.
