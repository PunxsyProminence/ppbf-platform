STATUS: WAITING-FOR-OVERWATCH

# TPLSPEED-1 plan: opening and issuing a workout, fewer trips to the database

Lane brief: section "TPLSPEED-1" in `docs/lane-briefs/WAVE5_2026-12-14.md` (branch `overwatch/lane-briefs`, never merged), under "Every lane" in `WAVE3_2026-12-13.md`. Read-only plan: no code changed. Facts re-read at origin/main `ba9b17bd375ffe43512d8fa6651428239c2bc4d1`. Nothing in the touched files has changed since the brief's `c19bfa04` (`git log c19bfa04..origin/main` on them is empty). Paths are under `apps/web`. Labels: OBSERVED (read in code), INFERRED, UNVERIFIED.

MIGRATIONS: NONE

## Facts, confirmed at origin/main

| # | Finding (brief, and the look-only comment on #2754 of 2026-12-14T03:17:03Z) | At main |
|---|---|---|
| F1 | The open asks `listUntestedTemplateDrills` and then `planTemplateIssue`, which works the same list out again as `plan.untested`. | CONFIRMED. `app/api/pilot/workout-templates/route.ts:97-98`; `refusedBeforeIssue` keeps only `plan.refused` (`:39-40`). `planTemplateIssue` sets `untested: await untestedAmong(...)` (`src/server/pilot/workoutTemplates.ts:653-659`); `listUntestedTemplateDrills` is `untestedAmong(resolveStepsToHead(...))` (`:513-518`). OBSERVED. |
| F2 | The two fail differently. | CONFIRMED. A failed untested read throws out of the GET and becomes `jsonError` (the whole open fails, `route.ts:97`, `:113-114`); a failed plan is `refused_drills: null` (`:41-47`) and the page says "Whether every step can be issued could not be checked. Issuing will check again." (`app/coach/workout-templates/page.tsx:573-577`). OBSERVED. |
| F3 | `readWorkoutTemplateFieldDrafts` does not need the plan; the three reads are awaited one by one. | CONFIRMED. It takes only `detail.template` (`route.ts:101`); the three `await`s sit in one object literal (`:97-101`). OBSERVED. |
| F4 | `planTemplateIssue` reads a drill with `getDrillWithDetail` up to three times, and lifecycles as often. | CONFIRMED. Drills: `resolveStepsToHead` (`workoutTemplates.ts:391`, heads only), `untestedAmong` (`:556`, plus `:568`, `:585`), the plan loop (`:697`). Lifecycles: `:383`, `:535`, `:685`; the last two ask the same id set (`referenceIds` from the same resolved items). `getOtherVersionAdoption` is also asked in both (`:550`, `:742`). One `getDrillWithDetail` is 2 round trips in sequence: one read, then 6 together (`src/server/pilot/drillLibraryV3.ts:424`, `:432`). OBSERVED. |
| F5 | The page starts the athletes list only after the workout has arrived. | CONFIRMED. `IssueToAthlete` fetches `/api/pilot/coach/athletes` from its mount effect (`page.tsx:347-375`) and is rendered only from the stored detail (`:1292`); the detail fetch is `:945`. OBSERVED. |
| F6 | `classPlans.ts` and `committedTemplateIssueSweep.test.ts` call the same plan. | CONFIRMED. `src/server/pilot/classPlans.ts:107`; `committedTemplateIssueSweep.test.ts:205`. OBSERVED. |
| F7 | After the save, the notes check reads the template and its steps a second time; `issueWorkoutTemplate` already holds them. | CONFIRMED. `app/api/pilot/workout-templates/issue/route.ts:158` calls `getWorkoutTemplateWithItems` for `result.template.template_id`; `issueWorkoutTemplate` read the same version at `workoutTemplates.ts:941`. A version's items do not change after it is written: an edit writes a new version (`workoutTemplateEdit.ts:400-405`), and the issue re-checks the version is current under lock (`assertIssueStillCurrent`). OBSERVED; that the held items equal the re-read is INFERRED from those lines. |
| F8 | Connection pool size. | `max: 10` (`src/server/pilot/db.ts:111`). Each `query` takes its own connection (`db.ts:127-130`). OBSERVED. |

Nothing dropped: no finding is already fixed or ruled.

## PR a: opening a workout

Allowlist: `app/api/pilot/workout-templates/route.ts`, `app/api/pilot/workout-templates/route.test.ts`, `src/server/pilot/workoutTemplates.ts`, `app/coach/workout-templates/page.tsx`, `app/coach/workout-templates/page.test.tsx`, new `src/server/pilot/workoutTemplateRoundTrips.pg.test.ts`. Size: about 150-200 changed lines outside tests (INFERRED).

1. **One plan per open (F1, F2, F3).** The detail branch asks `planTemplateIssue` once and sends `untested_drills: plan.untested` and `refused_drills` from `plan.refused`, mapped exactly as today. `readWorkoutTemplateFieldDrafts` runs alongside the plan (`Promise.all`). It already turns its own failure into "not checked" (header at `workoutTemplates.ts:254-260`), so it cannot fail the plan. `listUntestedTemplateDrills` stays exported and unchanged for its callers and tests; the route stops calling it.
2. **When the plan fails**, both keys are `null`: `untested_drills: null` and `refused_drills: null`. The template still opens (as a failed plan does today). What the page shows:
   - the existing sentence, unchanged: "Whether every step can be issued could not be checked. Issuing will check again." (`page.tsx:573-577`);
   - the confirm step shows no untested sentence, the same as today when there are none. There is no "no untested drills" line anywhere on the page today (`page.tsx:600`, shown only for a non-empty list), and none is added;
   - the page keeps `untestedDrills` as `null` when the key is `null` (today `namedDrills` turns any non-list into `[]`, `page.tsx:187-188`), so no later code can read "not read" as "none";
   - after issuing, the result names the server's own untested list (`issue/route.ts` `untested_drills`, `page.tsx:454`, `:646-647`), as OD-2026-10-11-005 ruling 1 asks ("before issuing and again in the result").
   - Counts and badges that use the list: none. The only users are the confirm sentence (`:600`) and the issue button's `refusedDrills?.length` (`:586`), which reads `null` as 0 and leaves the button on, as today.
   - This is one change of behaviour: a failed untested read no longer fails the whole open. See Q1.
3. **Each drill read once per plan (F4).** Inside `planTemplateIssue`, one per-call loader, a `Map` from drill id to the pending read, shared by `resolveStepsToHead`, `untestedAmong` and the plan loop. The same for `getOtherVersionAdoption`. The lifecycles `untestedAmong` reads (`:535`) are handed to the plan loop instead of read again (`:685`, same ids). `resolveStepsToHead`'s lifecycle read (`:383`) asks a different id set and stays. The loader lives in the call: nothing is kept between requests or between gyms. A failed read rejects the plan exactly as today.
4. **Drills read together, at most 2 at once.** The drill reads of a plan are started together through the loader with a limit of 2 drills in flight. One drill's read uses up to 6 connections at once (`drillLibraryV3.ts:432`), so 2 drills can ask for 12 on a pool of 10 (`db.ts:111`); the extra ones queue for a moment inside `pg`'s pool. One drill at a time keeps today's peak of 6. See Q2.
5. **The page starts the athletes read with the template read (F5).** The page starts `/api/pilot/coach/athletes` in the same handler that starts the detail fetch, keeps the answer in page state, and hands it to `IssueToAthlete`, which no longer fetches on mount. Its checks stay as written (wrong shape or an unreadable entry is a failed read; `null` until it answers, so loading is never drawn as "nobody"). A read for a template no longer open is dropped by the same `latest()` guard the detail read uses. "Check again" re-reads both, as the remount does today.
6. **`classPlans.ts` and `committedTemplateIssueSweep.test.ts` (F6)**: not edited; the plan's answers do not change, so their tests pass unchanged.

What each changed read takes off the screen and makes the server do:
- Plan read: while it runs, the template does not show (same as today). When it fails, the template shows with the sentence above; before, a failed untested read showed "That workout template could not be opened." The server does one plan instead of two.
- Athletes read: while it runs, the picker shows its loading state (same as today), now from the moment the template is asked for. When it fails, the existing failed state. The server does the same one read, earlier.

## PR b: issuing a workout (from a main holding PR a)

Allowlist: `src/server/pilot/workoutTemplates.ts`, `app/api/pilot/workout-templates/issue/route.ts`, `app/api/pilot/workout-templates/issue/route.test.ts`, `src/server/pilot/workoutTemplateRoundTrips.pg.test.ts`. Size: about 30-50 changed lines outside tests (INFERRED).

1. The `issued` result of `issueWorkoutTemplate` also carries the stored contact level of each issued step's template item, from the items it already read (`workoutTemplates.ts:941`), keyed by item id. It is a field the route reads; the route does not send it, so the JSON answer is unchanged.
2. The notes check (`issue/route.ts:157-168`) uses those levels instead of `getWorkoutTemplateWithItems`. A step whose item is not in that set still throws `APP_NOTES_ISSUED_STEP_NOT_READ`, so its level is "unknown" and the notes say they could not be checked (`.catch(() => null)`), never "below sparring".
3. Not changed: the `already_issued` path (`app_notes: null`), and the per-step `drillIsAtSparringLevel` probe after commit (`:164-167`): the brief asks only for the template re-read.

## Left exactly as they are

Every answer (refused, untested and issued lists, their order and words); the cue rule and the sparring check asked again inside the transaction on its own connection (`workoutTemplates.ts:711-714`, `coachCards.ts`); the lock order and `assertIssueStillCurrent`; the 404 for an athlete the coach cannot reach before any restriction is read (`issue/route.ts:79-87`); no cache between requests or gyms. No role, gate, permission line, reader, consent rule or audit row changes. No new words, warnings or messages.

## Prove it

- Named test: `src/server/pilot/workoutTemplateRoundTrips.pg.test.ts`. It uses the embedded-Postgres pattern of `appNotesAssignments.pg.test.ts` (one client behind the `./db` mock; only the session is a stand-in) and counts the client's `query` calls for a six-drill workout: (a) the template GET as a coach; (b) the issue POST. It asserts each drill id is read once per open, and that issuing reads `pilot.workout_templates` once. Both numbers, before and after, go in each PR body. Negative control: the same cases run against origin/main's source and fail.
- `workoutTemplateIssue.pg.test.ts`, `workoutTemplateIssue.test.ts`, `classPlans.pg.test.ts`, `committedTemplateIssueSweep.test.ts` and `appNotesAssignments.pg.test.ts` pass unchanged. If the same workout gives a different answer anywhere, I stop and post it.
- Test files that change, and why: `route.test.ts` (it mocks `listUntestedTemplateDrills` for the open; it will read `untested_drills` from the mocked plan, and one new case covers the failed plan sending both keys `null`); `page.test.tsx` (the athletes read now starts with the template read; a case for `untested_drills: null`).
- Two fresh-context reviewer subagents per PR, as the lane rules say. `validate` green.
- New shared file for pg suites: none (the new test is under `src/server/pilot/`).

## Files other open PRs hold

Checked every open PR at the time of writing: none touches these files. Open PRs #2748, #2749, #2753, #2758 and #2762 touch only `seed-data/workout-templates/*.csv`.

## Questions

QUESTION FOR App Overwatch: Q1. When the one plan fails at open, may the template open with both lists marked "not checked"?
- A (recommended): yes. `untested_drills: null`, `refused_drills: null`, the existing "could not be checked" sentence, no untested line before issuing, and the issue result names the untested drills as today. This is what a failed plan does today for refusals.
- B: no. A failed plan fails the whole open, as a failed untested read does today. This also stops the template opening when only the refusal check fails, which today still opens.
- Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (OD-2026-10-11-005 says the coach is told the untested drills "before issuing and again in the result"; it does not cover a failed read), the lane brief, the comment on #2754.

QUESTION FOR App Overwatch: Q2. How many drills may a plan read at once?
- A (recommended): 2. Up to 12 queries asked of a pool of 10; the extra ones wait a moment in the pool.
- B: 1. Each drill once, one after another; the peak stays at today's 6.
- Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (no ruling on pool use), the lane brief (asks for "a small limit" and to state it).
