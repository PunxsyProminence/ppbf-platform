STATUS: BUILDING

# CHANGED-1 plan: after a miss that was later made, what was recorded differently (CAP-G-017)

```text
SESSION: CHANGED-1 (claude/youthful-einstein-rn9pkv)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (file lists of open PRs #2523, #2522, #2479, #2408, #2364 read with gh api on 2026-12-09; none touches a file in the allowlist below; REGLAD-1 had no PR open then)
SCOPE: CAP-G-017 "What changed after failure?" analysis (PARTLY), lane CHANGED-1 started by App Overwatch on 2026-12-09 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing")
```

Plan only. Nothing is built until a comment starting `OVERWATCH: GO`.
Labels: OBSERVED (read in a file at `main` `ebb1a73`, file:line given, paths under `apps/web/`), INFERRED, UNVERIFIED.

## 1. What exists already (OBSERVED)

- **Intervention review** (`app/coach/intervention-review/page.tsx`; `src/server/pilot/interventionEvidence.ts`) lays out DECISION, PLANNED, ACTUAL, WHAT HAPPENED, WHAT WE LEARNED for an intervention. It covers interventions only; nothing compares a missed attempt with a later make (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:65`).
- **RECOVER-1** (merged `d3fb1c6d`): `src/lib/attemptRecovery.ts` pairs each missed attempt with the first later make at the same thing (same athlete, metric, direction, context type, context id: `sameThingKey`, `:78-81`) at the same or a harder target (`atSameOrHarderTarget`, `:83-89`; Q1 A on #2519). `buildRecoveryEntries` (`:103-129`) returns, per miss, `madeAgain = { attempt, attemptsLater, daysLater }` or null. `components/CoachAttemptRecovery.tsx` shows it as "After a miss" on the coach attempt log (`app/coach/attempt-log/page.tsx:630`).
- **The coach attempt log** is staff only (`RoleSessionGate allowedRoles={['coach','admin']}`, `page.tsx:501`) and holds the chosen athlete's newest 50 attempts from `GET /api/pilot/training-attempts?athlete_id=` (`page.tsx:400-408`), dropping any answer for another athlete (`:385-407`).
- **What an attempt records** (`src/server/pilot/trainingAttempts.ts:90-128`): context type and context id, metric, direction, target and achieved (source and effective), made, note, time, recorder's role, the current review state, the partly-done mark. **No drill or scale level is on an attempt.** The coach form sends a picked assignment or session id as `context_id` (`app/coach/attempt-log/page.tsx:685-707`) and the pairing keys on it (`src/lib/attemptRecovery.ts:80-81`; `src/lib/missToMake.ts:79-81`); the athlete form sends none (`components/AthleteAttemptLog.tsx:305-311`). (Corrected in #3056; #2645 added the assignment id and #2717 the session id.) Scale levels live on drills, session-script steps and workout-issue steps (`infra/azure/pilot_slice_postgres_drill_library_v3_migration.sql:142-153`, `..._session_scripts_migration.sql:88`, `..._workout_issues_migration.sql:87`), none tied to an attempt. Matching them by date would be a guess.
- **So, for a miss and its make,** context type and context id are equal by RECOVER-1's own pairing (INFERRED from `sameThingKey`): they can never be "recorded differently". What can differ is: when, target, result, coach review, who recorded it, the note; and what lies between them: days, attempts, interventions, holds.

## 2. The records reused, every reader of each, and its gate

Searches: non-test files under `apps/web/{src,app,components,lib}` naming the table, its module functions or its route (commands in the PR).

**Training attempts** (`training_attempts`, `v_training_attempts_effective`, `training_attempt_partials`, `listAttempts`, `attemptRecovery`): the attempts route (`requireRole` coach, organization_admin, admin, athlete + `assertActorCanAccessAthlete`, `app/api/pilot/training-attempts/route.ts:23,34-38`), `CoachAttemptRecovery`, `attemptRecovery`, `athleteDrillExposure`, `athleteIntelligence`, `behaviourObservations`, `blockReview`, `falseProgress`, `independentExecutions`, `interventionEvidence`, `privacyTiers`, `progressionSuggestions`, `sessionAutoClose`, `sessionStartEnd` (FATIGUE-1, merged since RECOVER-1's table), `trainingAttempts`; client readers `app/coach/attempt-log/page.tsx`, `components/AthleteAttemptLog.tsx`, `components/CoachIndependentMarker.tsx`. **None is edited.** The new code imports `buildRecoveryEntries` and `classifyAttempt` read-only and reads only the rows the coach page already holds.

**Intervention executions** (`intervention_executions`, `listExecutions`, `getExecution`): `GET /api/pilot/coach/intervention-executions` (`requireRole` coach, organization_admin, admin + `assertActorCanAccessAthlete` on a given `athlete_id`, `route.ts:38,90-107`), the intervention-review route, `interventionEvidence`, `blockReview`, `sessionScriptRuns`, `auditEntityOwners`, `patterns/types`; client readers `app/coach/intervention-executions/page.tsx`, `app/coach/intervention-review/page.tsx`, `app/coach/development-blocks/page.tsx`, `components/SessionScriptLiveDelivery.tsx`. **None is edited.** The new view calls the existing GET with the athlete on screen.

**Training holds** (`training_holds`, `listTrainingHolds`, `getActiveTrainingHold`, the route): `GET /api/pilot/training-holds` (staff: coach + `assertCoachReachesAthlete`, organization_admin/admin org-scoped; athlete own; parent linked; `route.ts:127-177`), `parent/safety`, `coach/athlete-check-in`, `escalations`, `board/escalation-summary`, `progression/assignments`, `scheduler`, `session-scripts/runs/[runId]/athletes`, `workout-templates/issue`, two operations routes, `shadow/formulas/observations`, and the modules `trainingHolds`, `athleteInjuries`, `clearedTonight`, `coachIntelligence`, `competitionSafetyGates`, `competitionSafetyLock`, `compliance`, `escalationLadder`, `safetyFlags`, `safetyReview`, `schedulerDb`, `privacyTiers`, `auditReadAllowlist`; client readers `sports-medicine`, `athlete-safety`, `progression-intelligence`, `parent/safety`, `admin/escalations`, `TrainingHoldBanner`, `PastTrainingHolds`, `AthleteWorkspace`, `CoachWorkspace`, `RefusalStamp`, `SignInPanel`. **None is edited.** The new view calls the existing staff GET with the athlete on screen (see Q1 for its gate).

**Intervention review and its learning signals:** not read and not edited by this lane. They keep their meaning.

## 3. The rule

- **Pairs:** `buildRecoveryEntries(attempts)` exactly as RECOVER-1 builds it; an entry is shown here only when `madeAgain` is set. Nothing about the pairing is re-implemented or changed, and "After a miss" is not touched.
- **Side by side, miss | make,** from the two rows: when (gym time); target (effective); result (effective achieved); coach review (`Confirmed`, `Corrected`, `Not reviewed`); recorded by (`athlete`, `coach`, `staff`, the page's own words); note (or `No note`). Each line whose two values differ ends with the words **"recorded differently"**; equal lines say **"same"**. Text only; no colour carries it.
- **Same in both (said once):** metric and context, with one line: *"When no assignment was recorded, attempts at the same metric and place are read together, whatever the drill; a recorded session id is its own place. Drill and scale level are not compared here."* (corrected in #3056: a recorded session id is part of the pairing key, `src/lib/attemptRecovery.ts:80-81`).
- **Between them:** gym days (`madeAgain.daysLater`); the attempts read together with them in between, each as its outcome word and numbers (RECOVER-1's words: missed, measured, partly done, disputed, or made at an easier target); and the number of attempts read separately in between (worded to match what the code counts, #3056). Exact, because the page's rows are the newest 50 and every row after a shown miss is among them (RECOVER-1 plan, section 3).
- **Interventions recorded during this time:** executions for this athlete (status not superseded, as `listExecutions` already filters) whose recorded start (`actual_start`, else `created_at` of a first version; a correction, version > 1, is a new row whose `created_at` is the correction's time, so without `actual_start` its start is not known and is shown as "start not on this corrected record", never used to leave it out; meaning review on #2526) is on or before the make and whose recorded end (`actual_end`) is empty or on or after the miss. Shown as protocol title, status word, start date, end date or "no end recorded". Planned, actual and narrative fields are not shown (they stay on the intervention pages).
- **Training holds recorded during this time:** holds for this athlete whose `placed_at` is on or before the make and whose end (`lifted_at`, else `expires_at` for an expired hold) is empty or on or after the miss. Shown as scope word (All training, No contact, Conditioning only), placed date, lifted or expired date, or "still active". Not shown: reason category, reason text, explanation, who placed it.
- **Defence in depth:** rows whose `athlete_id` is not the athlete on screen are dropped; the section is keyed to the athlete, so switching athletes discards the old reads.
- **A read that fails** says so for that part ("Interventions could not be read"), never "none".

## 4. What an entry holds, and its proposed words

Section heading **"Missed, then made: what was recorded differently"**, under "After a miss". Caption: *"Each missed attempt that was later made at the same or a harder target, beside the make, and what was recorded for this athlete in between. These are differences in the records, not reasons. Nothing here says why."*

```text
Missed Dec 1, 5:00 PM  →  Made Dec 3, 4:12 PM · Reps · Open floor
                 Missed            Made
Target           10 reps           10 reps            same
Result           8 reps            10 reps            recorded differently
Coach review     Not reviewed      Confirmed          recorded differently
Recorded by      athlete           coach              recorded differently
Note             No note           "slower first set" recorded differently
Between them: 2 days · read together: missed 9 (target 10) · 3 attempts read separately
Interventions recorded during this time: Footwork reset · completed · Dec 2 to Dec 2
Training holds recorded during this time: none recorded
When no assignment was recorded, attempts at the same metric and place are read together, whatever the drill; a recorded session id is its own place. Drill and scale level are not compared here.
```

Empty state: *"No missed attempt in this athlete's newest 50 was made again at the same or a harder target."* Never "fixed by", "because", "caused", "improved"; no score, rate, verdict, label, ranking, flag, colour state, `--locked`, warning, gate or AI; nothing written.

## 5. Who reads and writes

- **Reads:** whoever opens the coach attempt log today (coach; organization_admin and admin, which the page session maps to `admin`). Athletes and families: nothing new (the athlete's own log, `AthleteAttemptLog`, is untouched; parents read no attempts).
- **Data reads:** three existing GETs, each with its own existing gate, each for the athlete on screen: attempts (already loaded), intervention executions, training holds. No new route, reader, query, role, gate or table.
- **Writes:** none by this view. (INFERRED, existing behaviour: the holds GET closes expired holds on every read through `sweepExpiredHolds`, `src/server/pilot/trainingHolds.ts:401`; this view adds one more caller of that existing read.)

## 6. Build (one PR, this one)

| File | Change | Est. lines |
|---|---|---|
| `apps/web/src/lib/missToMake.ts` | new, pure: pairs from `buildRecoveryEntries`, the side-by-side lines, the between facts, the overlap rule for executions and holds | ~120 |
| `apps/web/components/CoachMissToMake.tsx` | new: renders section 4; fetches executions and holds for the athlete when at least one pair exists | ~190 |
| `apps/web/app/coach/attempt-log/page.tsx` | +2 lines: one import, one element `<CoachMissToMake key={athleteId} … />` beside `CoachAttemptRecovery` | 2 |
| `apps/web/src/lib/missToMake.test.ts` | new test | test |
| `apps/web/components/CoachMissToMake.test.tsx` | new test | test |
| `apps/web/app/coach/attempt-log/page.test.tsx` | only if its fetch mock needs the two new URLs answered | test |
| `docs/current/CHANGED1_PLAN.md` | this plan | doc |

**Size:** about 310 changed lines of code outside tests and this plan (as built, after review fixes: about 380, `missToMake.ts`, `CoachMissToMake.tsx`, page +2; exact count in the PR body). No migration, no route, no role or gate change, no navigation file, no shared add-a-line file.

**The named test (pass/fail):** `npx jest src/lib/missToMake.test.ts components/CoachMissToMake.test.tsx app/coach/attempt-log src/lib/attemptRecovery.test.ts` from `apps/web`. It passes when: a miss later made at an easier target only is not shown; a miss made at the same or a harder target is shown with each differing line marked "recorded differently" and equal lines "same"; an intervention or hold outside the time between is not listed and one overlapping it is; a row for another athlete is dropped; a failed read says "could not be read"; no forbidden word ("because", "fixed", "caused", "improved", "score") is rendered; RECOVER-1's own test passes unchanged. Each guard is watched to fail under a mutation before READY.

## 7. Questions

**QUESTION FOR App Overwatch: may the view read holds through the existing holds GET, whose staff gate is not written as `requireRole` + `assertActorCanAccessAthlete`?**

The brief says read with the same gates the attempt and intervention routes use. The holds GET gates staff its own way: a coach through `assertCoachReachesAthlete` (`training-holds/route.ts:164-168`), which is exactly what `assertActorCanAccessAthlete` runs for a coach (`src/server/pilot/access.ts:400-402`); an organization admin or admin by an organization-scoped query with no per-athlete check (`route.ts:171-174`; `trainingHolds.ts:402-410`), where `assertActorCanAccessAthlete` would also check the athlete is live in the organization (`access.ts:393-395`).

- **A (Recommended): reuse the holds GET as it is.** Same reach for a coach; for an admin the rows are still only this organization's and this athlete's; the page only offers live athletes of the gym. No new reader. Cons: the admin arm has no live-athlete check, and the read runs the existing expired-hold sweep.
- **B: leave holds out of this view.** The view shows interventions only. Cons: the brief's "any intervention or hold" is half met.
- **C: a new staff route for holds with the exact gate.** Cons: a new reader and route, which the brief says not to add.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "CAP-G-017", "what changed after", "side by side", "hold reason", "intervention" and "hold" headings: OD-2026-10-05-024, OD-2026-10-06-024, OD-2026-11-29-001 rule on placing, lifting and blocking, not on this read), `docs/current/CLOUD_LANE_RULES.md`, `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md`, `docs/current/RECOVER1_PLAN.md` and #2519's OVERWATCH comments, `docs/research/` and `docs/content-review/w4-sizing/W4_SIZING.md` (no "CAP-G-017" match), this brief, this PR's comments (none yet).

**Scope note (no question):** the brief lists "drill or scale level, session". Neither is on an attempt (section 1), so the view says so in one line and compares nothing there. Adding such a link would be a new field (PRESS-1 asks Jason a new-field question for contact level on #2523; this lane does not re-ask it).
