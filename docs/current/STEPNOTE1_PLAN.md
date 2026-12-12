# STEPNOTE-1 plan: step notes on issued workouts are for coaches (31E-F1)

Lane STEPNOTE-1, wave 2 (App Overwatch, 2026-12-12). One PR. Read at origin/main `6cd0b926` (the commit REVIEW-3P round 31 read).

## Finding 31E-F1: CONFIRMED (OBSERVED)

- `apps/web/components/IssuedWorkoutStepNotes.tsx:40-44` draws a non-empty `coach_note` as "Note: ..." on every screen that uses it.
- `apps/web/components/ParentAssignmentList.tsx:139` draws it for a guardian (`{step ? <StepNotes step={step} /> : null}`).
- The athlete's screens draw it too: `components/AthleteWorkspace.tsx:334`, `app/athlete/progression-intelligence/page.tsx:763, :964`; the guardian's page `app/parent/progression-visibility/page.tsx:159`.
- The server sends it to families: `app/api/pilot/progression/assignments/route.ts:85-88` returns `toFamilyIssuedWorkouts(...)` to `athlete` and `parent`, and `src/server/pilot/workoutIssues.ts:321` copies `coach_note: step.coach_note` into that family projection.

## Every writer of a step note (OBSERVED)

The field is `pilot.workout_template_items.coach_note` (templates v2 migration :82), copied once into `pilot.workout_issue_steps.coach_note` (workout_issues migration :93).

1. Template content import: `src/server/pilot/contentImport/specs/templates.ts:123` (`coach_note`, "Coach note."). The import files are made by `scripts/backbone-export-amateur-pro.mjs:424` and `scripts/backbone-export-youth-recreational.mjs:386` (`scripts/backbone-export-ft1-track.mjs:367` writes an empty note). This is where the pilot workouts' rewritten steps ("Explain the tactical pace signals ...") come from.
2. In-app template edit: `src/server/pilot/workoutTemplateEdit.ts:201` (parse), `:452-457` (insert into the new version). Gate: coach, organization_admin, admin (`app/api/pilot/workout-templates/route.ts:126, :136`).
3. Issue: `src/server/pilot/workoutTemplates.ts:1167` copies the template item's note, and `src/server/pilot/workoutIssues.ts:137-153` writes it. The issue route takes only `template_id`, `athlete_id`, `request_key` (`app/api/pilot/workout-templates/issue/route.ts:75-77`): **no note is typed at issue time and none is per athlete.** A template has no athlete column (templates v2 migration). So no coach-typed note meant for one athlete uses this field, and the brief's stop condition does not apply. (Coach notes to one athlete or family live in other tables: `pilot.coach_observations` via `app/api/pilot/parent-tasks/route.ts:78`, untouched here.)

## Every reader of a step note (OBSERVED)

| Reader | Who | Receives the note today | After this PR |
|---|---|---|---|
| `GET /api/pilot/progression/assignments` staff branch (`route.ts:72-73`) | coach, organization_admin, admin | yes | yes, unchanged |
| same route, family branch (`route.ts:84-88`, `workoutIssues.ts#toFamilyIssuedWorkouts`) | athlete, linked parent | yes | **no: `coach_note: null`** |
| same route, other admitted roles (`route.ts:85-87`) | anyone else past the gate | no workouts at all | unchanged |
| `GET /api/pilot/coach/cards` (`route.ts:206, :235-249`) | coach, organization_admin, admin | yes | unchanged |
| `GET /api/pilot/workout-templates` (template editor and library) | coach / org admin full rows; athlete, parent, volunteer, staff, platform owner get `workoutTemplateProjection.ts`, which already leaves out the item `coach_note` (Jason 2026-10-12, "strip them", cited at :22) | staff only | unchanged |
| Session script from a template (`sessionScriptAuthoring.ts:190`, `what_to_say`) | coach's script; the gym TV payload leaves out `what_to_say` (`gymTvs.ts:514-515`) | staff only | unchanged |
| `athleteDrillExposure.ts:226`, `progression.ts:560`, `athleteTrackProgress.ts:146` | read contact level or existence only, never the note | n/a | unchanged |
| Issue route answer (`issue/route.ts`) | coach, organization_admin, admin | staff only | unchanged |
| Print views | none found for issued workouts (grep of `IssuedWorkout`/`workout_issue` readers above is the whole list) | n/a | n/a |
| Offline copies | none: the screens hold the answer in page state only; `public/sw.js` is push-only, "NO fetch HANDLER AND NO CACHE" (:17) | n/a | n/a |
| Exports | no export route reads `workout_issue_steps`; the backbone export scripts write template import files (writers, above) | n/a | n/a |
| Audit | the issue's audit row lists steps by id, no note (`workoutTemplates.ts` audit details); the edit's audit row names edited fields, no text (`workoutTemplateEdit.ts:499-501`) | n/a | unchanged |

`ParentProgressSummary.tsx:134` reads `workouts` only to count; unchanged.

## Fix

- `src/server/pilot/workoutIssues.ts#toFamilyIssuedWorkouts`: each step is sent with `coach_note: null`. The key stays (null, not omitted) so `src/lib/issuedWorkouts.ts:76` `isTextOrNull(s.coach_note)` still reads the answer on every screen, an open page on an older bundle included; a null note already draws no "Note:" line (`IssuedWorkoutStepNotes.tsx:40`). Scale level, contact level, block and order are still sent as today.
- Comments that say the family is sent the note are corrected: `workoutIssues.ts` (family projection doc) and `app/api/pilot/progression/assignments/route.ts:57-64`. No code change in the route.
- The template editor and the template page label the field "Note for coaches" (GO item 2), so the coach who writes it knows who reads it.
- The `privacyTiers.ts` entry is corrected (GO item 1): staff only, tier `organization` (the staff-only tier, as `scheduler_attendance.note`), `toFamilyIssuedWorkouts` added to `enforcedBy`, and the note says families were shown it under App Overwatch's reading of OD-2026-10-10-004 ruling 5, changed by App Overwatch on 2026-12-12 (31E-F1), an AI decision, not Jason's own ruling.
- No family screen change, no new words to families, no permission, role, gate, reader-of-record, route, migration or audit change. Staff branches are untouched.

## A note an athlete already received

Nothing was kept on a device (no offline copy, above). The stored note stays in `pilot.workout_issue_steps` for coaches and admins; nothing is deleted or rewritten. A family page already open keeps showing the old line until its next read of the assignments; after deploy every read sends null and the line is gone. No message tells the family (no new warnings).

## File allowlist (exact, as amended by OVERWATCH: GO, comment 7662292197)

- `apps/web/src/server/pilot/workoutIssues.ts`
- `apps/web/app/api/pilot/progression/assignments/route.ts` (comment only)
- `apps/web/app/api/pilot/progression/assignments/route.test.ts`
- `apps/web/src/server/pilot/workoutIssues.pg.test.ts` (its family-projection case pinned the note; test only)
- `apps/web/src/server/pilot/privacyTiers.ts` (the `workout_issue_steps.coach_note` entry only; GO item 1)
- `apps/web/app/coach/workout-templates/TemplateEditForm.tsx` and its test (label "Note for coaches"; GO item 2)
- `apps/web/app/coach/workout-templates/page.tsx` and its test (label "Note for coaches:"; GO item 2)
- `docs/current/STEPNOTE1_PLAN.md` (this plan)

## Named test

`apps/web/app/api/pilot/progression/assignments/route.test.ts`, new case "athletes and parents are sent no step note; coaches and admins are", plus the existing family-shape cases updated to expect `coach_note: null`. Run: `cd apps/web && npx jest app/api/pilot/progression/assignments/route.test.ts`. Negative control: the same file against origin/main's `workoutIssues.ts` fails on the athlete and parent cases (the note comes through).

## Size

About 45 changed lines outside tests (most of it the privacyTiers note and comments); about 35 in tests. One PR. Open PRs checked 2026-12-12: only #2695 touches a file named here (`privacyTiers.ts`, lines 220-235); this PR edits only the entry at :775, so they merge cleanly (Overwatch, GO comment).

## Rulings checked

OD-2026-10-10-004 ruling 5 ("Fix or build it"; overwatch's reading: an issued workout keeps its coach note): the note is still kept and still read by staff, so no conflict. The `privacyTiers.ts` entry's note ("The athlete is shown it by that ruling") is an earlier reading, not Jason's words. The template route's family projection already strips item notes (Jason 2026-10-12, "strip them"); this makes the issued copy match.
