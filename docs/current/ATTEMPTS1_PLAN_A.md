# ATTEMPTS-1 PR a plan: check the context id and name the assignment (26E-F2, 26E-F3, 26B-F5 coach half)

Read-only plan. Nothing is built until "OVERWATCH: GO". Line numbers are at origin/main cc8384a.

## Findings confirmed at origin/main (OBSERVED)

- **26E-F2 CONFIRMED.** `apps/web/app/api/pilot/training-attempts/route.ts:84` takes `context_id` from the body and `:136` passes `body.context_id ?? null` on unchecked. `apps/web/src/server/pilot/trainingAttempts.ts:241-242` writes `context_type` and `context_id` as given; the only check before the insert is the athlete lookup (:215-220). `infra/azure/pilot_slice_postgres_training_attempts_migration.sql:31-33`: `context_id text null` with no foreign key. So any string, including another athlete's or another gym's record id, is stored.
- **26E-F3 CONFIRMED.** `apps/web/app/coach/attempt-log/page.tsx:86` offers "Drill assignment"; the record body (:545-553) sends `context_type` but never `context_id`, and the attempt card (:237) prints only the context type. Nothing says which assignment.
- **26B-F5 (coach half) CONFIRMED**, same lines as 26E-F3 plus route :136. Covered by the 26E-F3 fix. The adult half (`AthleteAttemptLog.tsx`, 26E-F1) is not in scope.

Readers of `context_id` today (OBSERVED): `sessionStartEnd.ts:144-148` groups 'session' attempts by a recorded id, else by gym day ("no screen records one today", :17); `src/lib/attemptRecovery.ts:79` uses it in a grouping key. Neither changes meaning: a refused id is never stored, and a stored id is still the same string. (`behaviourSampleWindows.ts:88` uses a window's own `context_id`, not an attempt's.)

## Which record each context names (the proposed rule)

| context_type | record | table and check |
| --- | --- | --- |
| `session` | the athlete's training session | `pilot.sessions` where `organization_id`, `session_id`, `athlete_id` match |
| `drill_assignment` | the athlete's drill assignment | `pilot.drill_assignments` where `organization_id`, `assignment_id`, `athlete_id` match |
| `assessment` | the athlete's assessment | `pilot.assessments` where `organization_id`, `assessment_id::text`, `athlete_id` match |
| `film_study`, `open_floor`, `technical_sparring`, `sparring_games`, `sparring_drills`, `open_sparring` | no athlete record exists for these | any non-blank `context_id` is refused |

A blank or missing `context_id` stays allowed for every context, as today (the athlete's own log sends none). This is the Question 1 below.

## Fix

**Server (26E-F2)** in `trainingAttempts.ts` `recordAttempt`, after the athlete lookup and the medical check (whose refusal still comes first) and before the insert: trim `contextId`; blank becomes null. If non-null, read the record from the table above with organization, id and athlete all bound (an assessment id is compared lower-case, as Postgres prints a uuid); no row, a context with no record type, or an id over 200 characters throws `ValidationError` with ONE message for every case (OVERWATCH on #2645): "That context id is not a session, drill assignment or assessment of this athlete." So it never says whether an id exists for another athlete or gym. The route (`route.ts`) also refuses a non-string `context_id` with the same message before anything is read. Status 400 through the existing `jsonError`. No role, gate, reader or audit row changes; the access check on the athlete (route :110) still runs first.

As built after the GO: Q1 A, Q2 A, Q3 A. The coach page also says when a re-read of the assignments fails (the list kept is marked as possibly out of date) and the card says "(name could not be read)" when the names could not be read.

**Coach page (26E-F3, 26B-F5 coach half)** in `coach/attempt-log/page.tsx`:
- When an athlete is picked, the page reads that athlete's assignments from the existing `GET /api/pilot/progression/assignments?athlete_id=` (coach and admin already pass its gate; no route change).
- When "Drill assignment" is the context, a second select appears: "Which assignment", listing the athlete's open assignments (status `assigned` or `in_progress`) by drill name and due date. Picking one sends it as `context_id`. Question 2 is whether the pick is required.
- If the read fails, the page says so with "Try again"; it never shows an empty list as "no assignments".
- The attempt card names the assignment: "drill assignment: <drill name>" when the id is one of the athlete's assignments read above (any status, so a completed one still names); "drill assignment (assignment not found)" when an id is stored but not in the list; nothing extra when no id was stored (older rows).
- Switching athlete clears the picked assignment, as the other per-athlete fields are cleared (WRONGREC-1).
- A changed action, named: the "Drill assignment" context gains the "Which assignment" select.

## Allowlist

- `apps/web/src/server/pilot/trainingAttempts.ts`, `apps/web/src/server/pilot/trainingAttempts.test.ts`
- `apps/web/app/api/pilot/training-attempts/route.ts`, `apps/web/app/api/pilot/training-attempts/route.test.ts`
- `apps/web/app/coach/attempt-log/page.tsx`, `apps/web/app/coach/attempt-log/page.test.tsx`
- one pg case in `apps/web/src/server/pilot/trainingAttemptReviews.pg.test.ts` (an existing attempts suite that calls the real `recordAttempt`), only if its schema already carries the three record tables; otherwise not added and said under BLIND SPOTS
- this plan file

Not touched: `AthleteAttemptLog.tsx`, the assignments route, any migration. MIGRATIONS: NONE. Open PRs checked for these files (all 31 open): none hold them.

## Named test and negative control

`cd apps/web && npx jest src/server/pilot/trainingAttempts.test.ts app/api/pilot/training-attempts/route.test.ts app/coach/attempt-log/page.test.tsx`

New cases: another athlete's assignment id, another gym's id, a made-up id, an id with `open_floor`, a non-string id are each refused and nothing is inserted; the athlete's own session, assignment and assessment ids save; a blank id saves as null; the page sends the picked assignment id, lists only open ones, names the assignment on the card, says when the read fails, and clears the pick on an athlete switch. Negative control: the same files against origin/main's source fail the new cases.

## Size and split

One PR. About 60 changed lines in the server files and about 110 in the page, outside tests: about 170.

## Questions for App Overwatch (recommended first)

Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched "attempt", "context_id", "assignment"), docs/current/CLOUD_LANE_RULES.md, this lane's brief, docs/research/ (no attempt context rule), the FATIGUE-1 comment in `sessionStartEnd.ts`.

1. Which record each context names. **A (recommended):** the table above; contexts with no athlete record refuse any id. B: check only `drill_assignment` and pass other ids unchecked. (B leaves 26E-F2 open for the other contexts.)
2. Is the assignment pick required on the coach form when "Drill assignment" is chosen? **A (recommended):** required; with no open assignments the form says "This athlete has no open drill assignments" and the coach picks another context. B: optional ("Not tied to an assignment").
3. Must the server refuse an assignment that is not open? **A (recommended):** no: it must be the athlete's, in this gym; "open" is only what the picker lists, so an attempt logged just after the assignment was marked complete still saves truthfully. B: refuse any status but `assigned`/`in_progress`.
