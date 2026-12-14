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

## PR c, confirmed again at origin/main 9c28f4c1 (2026-12-14)
Wave 5's "Every lane, added" (`docs/lane-briefs/WAVE5_2026-12-14.md`, branch `overwatch/lane-briefs`) binds this PR. Paths are under `apps/web`.

### 18A-F5: CONFIRMED (lines have moved since the brief)
- **Never shown.** The note box shows `attendanceNote`, which is `''` unless a draft was typed for this class and athlete (`app/schedule/page.tsx:1199-1201`; the box at `:2154-2159`). Nothing else on the page reads an attendance row's `note`: the only other `.note` read is the check-in restriction (`:1603`). The stored status is not loaded either. The select shows `'present'` unless typed (`:1200`), so an untouched second press turns an Excused into Present.
- **Erased.** The Save press always sends `note: attendanceNote` (`:2180-2186`), which is `''` when untouched. The route takes it as `note` (`app/api/pilot/scheduler/route.ts:1921`). It keeps the stored note only for an athlete beyond the coach's reach (`:1946-1949`). The upsert writes `else excluded.note`, so the note becomes `''` (`src/server/pilot/schedulerDb.ts:1358-1361`; the brief's `:980` has moved).
- **Readers today.** `scheduler_attendance.note` is a staff note (`src/server/pilot/privacyTiers.ts:825-845`, tier organization). A family's GET drops it (`familyAttendance`, `route.ts:738-749`, used at `:974`). For a coach, an athlete beyond reach is sent `note: ''` (`registerOnlyAttendance`, `:760-762`, used at `:839`). The office reads the whole gym. This PR changes none of these readers.
- Other writers checked: no other screen sends a staff `attendance_checkin` or any `bulk_attendance_checkin` (searched apps/web and the repo; `components/AthleteImHere.tsx:259` is a family check-in with no note). The family upsert (`FAMILY_ATTENDANCE_UPSERT_SQL`) and the session-run register writes (`schedulerDb.ts:1514`, "the note is kept") are not touched.
- OWNER_DECISIONS.md has no ruling on the attendance note's display or on keeping it (searched: "attendance note", "note", 18A-F5). WRONGREC-1 (OVERWATCH: B on #2540) ruled that the form keeps showing the mark just stored after a save. This PR keeps that.

### The fix
**Page** (`app/schedule/page.tsx`).
- When no draft is typed for this class and athlete, the form shows the stored mark. That is the status and the note from the `attendance` rows the page already holds for that class and athlete. With no row, it shows Present and an empty note, as now.
- The draft remembers whether the note box was changed. The Save press sends `note` only then. A box cleared on purpose is a change and sends `''`, which erases. A press where the box was not touched sends no `note` key.
- The status select is filled the same way. It is always sent, as now.
- Who sees the note does not change. The box exists only for staff (`!isFamily`). A family's rows carry no note. A coach beyond reach gets `''`, so the box shows nothing. Typing there is refused by the existing `assertNoNoteBeyondReach`.

**Route** (`app/api/pilot/scheduler/route.ts`).
- `attendance_checkin` from staff with no `note` key keeps the stored note: the athlete joins `keepExistingNote`. A new row still gets `''`. `note: ''` still erases, and a typed note still replaces.
- `bulk_attendance_checkin`: an entry with no `note` key keeps the stored note in the same way (`keepExistingNoteFor`).
  - Meaning change, named: such an entry used to erase. No screen sends this action (searched).
- The family path, `assertNoNoteBeyondReach`, the reach rule, the SQL and `privacyTiers.ts` are unchanged. No migration, no new route, no new reader.

**After the save** (wave 5: a 5xx or a dropped connection is "not known"; only a 4xx is a refusal). See Q1 for the scope.
- On a 4xx, the server's words show, as now.
- On a 5xx, a gateway page or no answer, the line says: "Not known whether the mark was saved. Reading the register again." The schedule is then read again with the existing read after a lost answer.
- The line then says what the register shows for that athlete in that class:
  - "The register shows this mark." This is when the status matches what was sent, and the note too, if one was sent.
  - "The register does not show this mark."
  - "Not known whether the mark was saved: the register could not be read again. Check it before saving again."
- These are PROPOSED words.

### Reads (wave 5, "Every lane, added")
- **No new read.** The stored note and status come from the `attendance` rows the page already holds, from its load and from the quiet read after a save.
- **One existing read repeated:** after a lost answer to a staff mark, the schedule is read again with `LOST_ANSWER_REREAD` (quiet, background).
  - What it takes off the screen while it runs: nothing. The lists stay, and no loading state shows.
  - What it takes off the screen when it fails: nothing. The lists stay (REREAD-2), and the line says the register could not be read again.
  - What it makes the server do: one `GET /api/pilot/scheduler`. That is `listSchedulerStore` plus the role and reach filters, the same as any reload of this page.
- **A failed read keeps an old list.** Today, after a background read fails, the page keeps its lists and says nothing (`loadSchedulerState`, the `background` branch). This PR adds two uses of the `attendance` list, so each says the read failed:
  - The register form's stored status and note. Under the box: "The schedule could not be read again, so this mark and note may be out of date."
  - The existing uses of the same list stay as built: the "Registrations and attendance" list and its "No registration or attendance records visible for your role." line (`:2263-2274`, `:2343`). Q2 asks whether this PR gives them the same line.
  - The page would hold one flag, "the last read failed", set in that `background` branch and cleared by the next good read.

### Questions
**QUESTION FOR App Overwatch: Q1, how far does "a 5xx is not known" go in this PR?**
- Today `runAction` counts the app's own 500 (`{error: 'Internal server error'}`, `src/server/pilot/http.ts:280`) as an answer and shows it as a refusal. On a dropped connection it says "That did not go through." Both are at `page.tsx:1068-1100` and `:1152-1166`.
- A (recommended): the staff register mark only, the press this PR changes, with the words above. Every other action keeps `runAction`'s present handling, and a later lane takes those up.
- B: every action `runAction` sends treats a 5xx as lost. That changes answers for register, cover, create, request and review, each of which would need its own "what the record shows" line. That is outside 18A-F5.

Checked, not answered in: OWNER_DECISIONS.md, the wave 3 and wave 5 briefs, CLOUD_LANE_RULES.md.

**QUESTION FOR App Overwatch: Q2, the "out of date" line on the existing attendance list.**
- A (recommended): yes. The same flag adds one line above "Registrations and attendance" while it is set, and the "No registration or attendance records visible" line does not show while it is set. That is about 10 lines.
- B: the form only. The list keeps today's REREAD-2 behaviour.

Checked, not answered in: the same.

**QUESTION FOR App Overwatch: Q3, two staff editing one note.**
- Today a mark is last-writer-wins for the status. With this PR, a stored note that changes while a form shows it untouched updates in place on the next read.
- A note the coach has typed over replaces whatever is stored. This is last-writer-wins, as the status is.
- A (recommended): keep last-writer-wins. The brief asks for no compare, and adding one would need an `opened` note on the route.
- B: send the note the form opened on, and refuse with the stored note when they differ, as edit_class does.

Checked, not answered in: the same.

### Size and tests
- Page about 90 lines, route about 10, package.json 1 (the new pg suite). Under 400.
- Named tests:
  - `npx jest app/schedule/attendanceNote.test.tsx app/api/pilot/scheduler/attendanceNote.test.ts`:
    - the stored note and status show for staff;
    - an untouched press sends no `note`, and a cleared box sends `''`;
    - a family and a coach beyond reach see no note;
    - the route keeps the note with no key and erases it on `''`;
    - a 5xx and a dropped connection read again and say what the register shows;
    - the out-of-date line.
  - A real-Postgres case through the route: mark with a note, mark again with no note (kept), then with `''` (erased). New suite `src/server/pilot/schedulerAttendanceNote.pg.test.ts`, registered as `test:migrations:scheduler-attendance-note`.
- Negative control: the show, keep and lost-reply cases fail at origin/main.
