# CLASSEDIT-1 plan: edit a class; keep attendance notes

Lane CLASSEDIT-1, App Overwatch wave 3 brief of 2026-12-13 (REVIEW-3P findings 12B-F11 and 18A-F5).
Read at origin/main `721ae84`. Paths are under `apps/web`. Labels: OBSERVED (read in code, file:line), INFERRED.
The rulings quoted from the brief are App Overwatch's technical rulings, not Jason's.

## Findings, confirmed at origin/main

### 12B-F11: CONFIRMED. A class cannot be edited.
- OBSERVED: the action list `app/api/pilot/scheduler/route.ts:68-80` has `create_class`, `cover_class`, `cancel_class`, `restore_class` and no edit. `cover_class` (`:1066-1109`) changes only the cover coach.
- OBSERVED: `src/server/pilot/schedulerDb.ts` writes a class only in `createSchedulerClasses` (`:206`), `setSchedulerClassCover` (`:315`), `cancelSchedulerClass` (`:349`), `restoreSchedulerClass` (`:382`), and the 'full' status in `registerForClassTransactionally` (`:582-587`) and `cancelSchedulerRegistration` (`:731-743`). No function changes title, start, end, place, capacity or coach.
- OBSERVED: `app/schedule/page.tsx` class row (`:1200-1290`) offers Register, Cover Class, Cancel Class, Restore class. No edit.
- So a change means cancel and recreate; the new class has none of the old one's registrations.

### 18A-F5: CONFIRMED (lines have moved since the review).
- OBSERVED: the stored note reaches staff who read the register: `route.ts:771-773` hands a coach the attendance row with its note for athletes they reach (`registerOnlyAttendance`, `:704`, blanks it otherwise); an admin gets the whole store (`:740-742`). Families never get it (`familyAttendance`, `:682`).
- OBSERVED: the page never shows it. The note's only use in `app/schedule/page.tsx` is the draft: `:1027` shows `attendanceDraft.note` only when the draft was typed for this class and athlete, otherwise `''`; the textarea is `:1864-1871`. Nothing reads `attendance[].note`.
- OBSERVED: marking again erases it. The Save press (`:1891-1898`) always sends `note: attendanceNote`, which is `''` unless retyped; `route.ts:1782` keeps it; `ATTENDANCE_UPSERT_SQL` (`schedulerDb.ts:1047-1078`) sets `note = excluded.note` unless the athlete is beyond the coach's reach (`:1070-1073`).
- Brief cited `page.tsx:1773-1776` and `schedulerDb.ts:980`; they are now `:1864-1898` and `:986-994`/`:1047-1078`.

Nothing in either finding is already fixed or ruled differently. OWNER_DECISIONS.md has no ruling on editing a class or on the attendance note's display (searched: "edit", "reschedul", "attendance note", "waitlist", 12B-F11, 18A-F5). WRONGREC-1 (OVERWATCH: B on #2540) ruled that the draft stays on screen after a save; PR c keeps that.

## The fix

### PR a: server (`edit_class`)
New action `edit_class` on `POST /api/pilot/scheduler`. No new route, so `apiRouteInventory.json` is unchanged.

Who (ruling: "the roles that may create a class may edit it, with the same organization check"):
- Office (`canManageAll`: admin, organization admin): any class of its own gym. A new coach must be an active coach of the gym (`assertActiveCoachAccount`, the create check).
- Coach: see Q1 (recommended: a class whose coach or scheduler they are; they cannot hand it to another coach, as at create).
- Every other role: 403, as create.
- Private session (`coaching_request_id` set): only the office may create one (`review_coaching_request` is office-only, `route.ts:1472-1480`), so only the office may edit one. What can change: Q2.
- The class is read by `(organization_id, class_id)`; another gym's class answers as missing, as cover and cancel do.

What can change: title, start, end, place, capacity, coach. Each through the create validation: `requiredString`, `toIso` (gym time), `requiredInt` with 1-200, end after start. The linked plan (`script_id`), status, cover coach, registrations, attendance and any run tied to the class are not touched. Only the one class named changes; the other classes of a weekly set are separate rows (`schedulerDb.ts:184-187`) and stay.

Refused, each with a reason (`ValidationError` 400 unless said):
- cancelled: "This class was cancelled." (the words cover_class uses)
- ended (`end_at <= now()`, on the database clock under the lock, as register reads it): "This class has ended."
- attendance taken (any `scheduler_attendance` row for the class, family check-ins and live-session marks included): "Attendance has been taken for this class."
- capacity below the number registered (the count register uses, deleted athletes skipped): "N athletes are registered. Capacity cannot be lower than that."
- changed since the form was opened (409): the request carries the six values the form opened on (`opened: {title, start_at, end_at, location, capacity, coach_account_id}`); under the lock they are compared with the row. Any difference: "This class was changed by someone else. Here it is now." and the current class in the answer. Not `updated_at`, which a registration also bumps.
- nothing changed: answered `ok` with `changed: false`, no write, no audit row.

How: `editSchedulerClass` in `schedulerDb.ts`, one transaction: lock the class row `for update` (the lock register, cancel and cancel_registration take, in the same class-first order); the checks above; update the fields and `updated_at`; set status 'open' or 'full' by the count `restoreSchedulerClass` uses (a capacity change can move it either way; a cancelled class never gets here); Q3 for a waitlist; write one audit row in the same transaction (`writePilotAuditEvent(audit, client)`, as `setSchedulerClassCover`): `event_type: 'update'`, `entity_type: 'scheduler_class'`, `details: { action: 'edit_class', class_id, before: {...changed fields}, after: {...changed fields} }`. If the audit insert fails, the edit is rolled back.

No email, message or notification is sent. No migration.

### PR b: screen
- `app/schedule/page.tsx`: an "Edit class" button on an upcoming class row for those PR a allows (the screen hides it from others; the server decides). It opens the create form's fields filled with the class (times through `gymDateTimeLocalValue`), remembers what it opened on, and sends `edit_class`. Existing classes only: `btn`, `btn--ghost`, `input`, `select`, `textarea`, `t-body`, `t-muted`.
- On 409 the form shows the server's current values with the server's sentence, so the coach sees the new values before pressing again.
- Lost reply (no answer, or a 5xx): "Not known whether the change was saved. Reading the schedule again." Then the schedule is read and the line says what the record shows: "The class shows your change." or "The class does not show your change." Never "saved" or "not saved" on a lost reply.
- The family's booking line: `registrationLine` (`page.tsx:182-186`) names the class by title only. It gets the class's start (`formatGymStamp`, gymTime.ts) from the class the page already holds, so after a time change the family's own line shows the new time. Staff lines get the same. A private session's family line already reads the booked class's time (`requestTimeLine`, `:1186-1193`) and so shows the new time with no change.
- No new warning to anyone.

### PR c: attendance note (18A-F5)
- Page: when no draft is typed for this class and athlete, the form loads the stored note from the `attendance` rows the page already holds (and the stored status, so the form shows the mark as stored). Shown in the textarea it already has, so only staff who already read the register see it; a family never receives it (`familyAttendance`), and a coach beyond reach receives `''` (`registerOnlyAttendance`) and sees nothing.
- The page sends `note` only when the coach changed the note field. A cleared field is a change and sends `''`, which erases on purpose.
- Route: `attendance_checkin` and `bulk_attendance_checkin` with no `note` key keep the stored note (the athlete is added to `keepExistingNoteFor`; a new row still gets `''`). `note: ''` still erases. The beyond-reach rules (`assertNoNoteBeyondReach`, `keepExistingNote`) are unchanged.
- Meaning change named: the bulk action with an entry that has no `note` used to erase; it now keeps. No screen calls the bulk action (searched); `privacyTiers.ts` entry unchanged.

## Questions

**QUESTION FOR App Overwatch: Q1 which classes a coach may edit.**
- A (recommended): a class whose coach or scheduler they are (`coach_account_id` or `scheduled_by_account_id`); the cover coach is not enough, because cover is self-granted in one press (`route.ts:1086-1090`) and the cancel rule makes a cover wait an hour for that reason. A coach cannot name another coach, as at create (`route.ts:1003-1005`).
- B: any class a coach runs, cover included (`actorRunsClass`).
- C: any class of the gym.
Checked, not answered in: OWNER_DECISIONS.md, the brief, CLOUD_LANE_RULES.md, `schedulerCancelRule.ts`.

**QUESTION FOR App Overwatch: Q2 what a private session's edit may change.**
- A (recommended): start, end and place. Title, capacity and coach stay: the coach is the one the office assigned on the request (`assigned_coach_account_id`), cover is refused for the same reason (`route.ts:1080-1085`), and capacity has no meaning on a one-athlete session.
- B: also the coach, written to the class and to the request's assigned coach in the same transaction.
Checked, not answered in: OWNER_DECISIONS.md, the brief, SCHED-1 22B-F1 (Q3 = A on #2597) comments in route.ts and schedulerDb.ts.

**QUESTION FOR App Overwatch: Q3 a capacity raised over a waitlist.**
- A (recommended): the earliest waitlisted athletes under no all-training hold are moved to registered, up to the new capacity, by the freed-seat rule `cancelSchedulerRegistration` already uses (SCHED-1 Q2 = A), and listed in the audit row. Otherwise a new registration would take a seat ahead of them.
- B: nobody is moved; waitlisted stay waitlisted.
Checked, not answered in: OWNER_DECISIONS.md, the brief ("Registrations ... stay" read as: none removed or moved to another class), SCHED1_PLAN_A.md.

**QUESTION FOR App Overwatch: Q4 a live session tied to the class.**
- A (recommended): a start or end change is refused while a session run is tied to the class (`session_script_runs.class_id`), with "A session is running on this class."; the other fields may change.
- B: allowed; the run stays tied.
Checked, not answered in: OWNER_DECISIONS.md, the brief, `sessionRunClass.ts`.

## PR split, allowlist, size

| PR | Files (allowlist) | Changed lines outside tests |
|---|---|---|
| a | `app/api/pilot/scheduler/route.ts`, `src/server/pilot/schedulerDb.ts`; tests `app/api/pilot/scheduler/editClass.test.ts` (new), `src/server/pilot/schedulerEditClass.pg.test.ts` (new) | about 220 |
| b | `app/schedule/page.tsx`; test `app/schedule/editClass.test.tsx` (new), updates to any existing `app/schedule/*.test.tsx` that pins the booking line's words | about 200 |
| c | `app/schedule/page.tsx`, `app/api/pilot/scheduler/route.ts`; tests `app/schedule/attendanceNote.test.tsx` (new), `app/api/pilot/scheduler/attendanceNote.test.ts` (new) | about 50 |

Open PRs checked for these files (2026-12-13): #2716, #2557, #2556, #2555, #2554, #2553, #2479, #2408, #2364. None touches them. Wave 3's other lanes name none of them.

No role, gate or `requireRole` line changes: `edit_class` sits behind the same `requirePrincipal` and the same role check as `create_class`. No migration, no new route, no AI, no outgoing message.

## Named tests and negative controls
- PR a: `cd apps/web && npx jest app/api/pilot/scheduler/editClass.test.ts`: who may edit (coach, office, other roles, another gym), each refusal, the 409 with current values, nothing-changed, the audit row's before and after. `schedulerEditClass.pg.test.ts` (real Postgres, CI's pg shard): the lock against a registration racing a capacity cut, status open/full, the waitlist per Q3, registrations and attendance unchanged, audit rolled back with the edit. Negative control: against origin/main's source the action does not exist and every edit case fails.
- PR b: `npx jest app/schedule/editClass.test.tsx`: the form opens on the class, sends what it opened on, shows the 409's values, the lost-reply wording and re-read, and the family's booking line with the new time. Negative control: fails at origin/main's page.
- PR c: `npx jest app/schedule/attendanceNote.test.tsx app/api/pilot/scheduler/attendanceNote.test.ts`: the stored note shows for staff, is sent only when changed, an untouched re-mark keeps it, a cleared field erases it; a coach beyond reach and a family see none. Negative control: the show and keep cases fail at origin/main.
- Real-Postgres suites cannot start in this sandbox (earlier lanes record the embedded Postgres missing a library); they run in CI.

## GO and answers (App Overwatch on #2724, comment 7680813632)
"OVERWATCH: GO for PR a, with four answers. PR b and PR c open after it as planned."
- Q1: the cancel rule (#1595, OD-2026-10-22-001), reused, not copied: the class's own coach or scheduler, its cover coach once the cover is an hour old, and the office; after the start, the office only. A coach, cover included, never changes who coaches the class. Built: `classEditRefusal` calls `classCancelRefusal`.
- Q2: A. Q3: A, and the answer says how many moved up (`moved_up`). Q4: A.
- Recorded in the pg suite: a lowered capacity against registrations read under the same lock, and two edits at once (`schedulerEditClass.pg.test.ts`, "two at once").

## Readers of a moved class (checked at origin/main 721ae84, as the GO asked)
OBSERVED: no reader keeps a copy of a class's time. Each one reads `pilot.scheduler_classes` when it runs, so a moved class is judged by its new time:
- "Upcoming" and the family's lists: `GET /api/pilot/scheduler` reads `listSchedulerStore` (`schedulerDb.ts`), and the page judges upcoming from `start_at` and `end_at` as read.
- The weekly set: each class is a row of its own (`createSchedulerClasses`); nothing links them, so the other weeks keep their own times, and the edit touches one row.
- Gym TV and the public wall (`wallDisplayDb.ts:77-85`), on the floor (`onTheFloor.ts:179-184`), the floor count (`floorCount.ts`), attendance reports (`attendanceReporting.ts:138-139`), gym setup status (`gymSetupStatus.ts:180`), the roster export, and session-to-class ties (`sessionRunClass.ts:81`, `:418`, `:528-553`) all select the class's columns when they run.
- Reminders: there is no class reminder. Email and push alert kinds are only `safety_escalation`, `parent_reply`, `guardian_message`, `gym_notice`, `family_note` and `coach_message` (`src/shared/emailAlerts.ts:69-73`), and nothing queues a message about a class. So no reminder can go out with the old time, and this lane sends none.
- One edge: a lost-reply retry of the original create, arriving after the class was edited, is answered with `CLASS_REQUEST_KEY_REUSED` ("nothing was added this time"), because `createSchedulerClasses` compares its rows with the request. Nothing is duplicated.
