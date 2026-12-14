STATUS: READY-FOR-MERGE-CHECK

# GAIN-1 plan: after a miss, a later attempt beyond the best recorded before it (CAP-G-013)

```text
SESSION: GAIN-1 (claude/fervent-brahmagupta-fmnr5c)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (files checked against open PRs #2531, #2530, #2479, #2408, #2364 on 2026-12-09; READY-1 and ADAPT-1 had no PR open then)
SCOPE: CAP-G-013 "Recovery to improved performance" (PARTLY in CONFIRM-XW), lane GAIN-1 started by App Overwatch on 2026-12-09 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011
```

Plan, GO'd by Overwatch on #2532 (P1 as recommended) and built in the same PR.
Labels: OBSERVED (read at `main` `7a4c6e9`, file:line given), INFERRED, UNVERIFIED. Paths are under `apps/web/` unless they start with `docs/` or `infra/`.

## 1. What exists already (OBSERVED)

**CONFIRM-XW's finding.** CAP-G-013 is PARTLY: "Recovery after a failure is not tested or computed; improvement is a coach-entered verdict on an intervention, not a failure-to-better-performance measure" (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:63`, `:241`).

**The record.** One row per attempt in `pilot.training_attempts`, read through `pilot.v_training_attempts_effective`: metric, context type and id, stored `direction` (`at_least` | `at_most`, `src/server/pilot/trainingAttempts.ts:39`), target, achieved, made, attempted time; plus the effective (coach-corrected) target, achieved and verdict, `review_state`, and the partly-done parts (`trainingAttempts.ts:127-145`).

**The read this lane reuses (no new one).** `GET /api/pilot/training-attempts?athlete_id=` (`app/api/pilot/training-attempts/route.ts:31-50`): `requireRole(principal, ATTEMPT_ROLES)` (coach, organization_admin, admin, athlete; `:24`, `:34`), `assertActorCanAccessAthlete(principal, athleteId)` (`:38`), then `listAttempts(principal.organizationId, athleteId)` (`:45`), which reads only `where v.organization_id = $1 and v.athlete_id = $2`, newest 50 (`trainingAttempts.ts:276-289`). The coach attempt log page loads it for the athlete picked (`app/coach/attempt-log/page.tsx:401-410`), behind `RoleSessionGate allowedRoles={['coach', 'admin']}` (`:502`), and already mounts RECOVER-1 and CHANGED-1 on those rows (`:631-632`).

**RECOVER-1's rules** (`src/lib/attemptRecovery.ts`, merged d3fb1c6d): `classifyAttempt` gives made / missed / measurement / partly done / disputed from the effective verdict (`:63-76`): partly done and disputed are neither a make nor a miss and still count as attempts in between; "the same thing" is `sameThingKey`: same athlete, metric, direction, context type and context id (`:78-80`); a target is read harder by the stored direction (`atSameOrHarderTarget`, `:83-88`); days are gym calendar days (`gymDaysBetween`, `:91-100`); `buildRecoveryEntries` gives one entry per miss, newest first (`:103-129`).

**CHANGED-1** (`src/lib/missToMake.ts`, merged c775f6f1) builds on `buildRecoveryEntries` only for misses that were made again, and keeps only `athleteId`'s rows first (`:86-108`).

**What is still missing.** Nothing compares an attempt after a miss with the athlete's own best before that miss. RECOVER-1 asks "made again at the same or a harder target than the miss"; this asks "went beyond the best recorded before the miss", which can differ both ways (an athlete can make the missed target again without beating an earlier best, or beat an earlier best result while still missing the target).

**Every reader of training attempts** (grep of `src`, `app`, `components`, `lib` for `training_attempts`, `v_training_attempts_effective`, `listAttempts`, `training-attempts`, tests left out): `src/server/pilot/trainingAttempts.ts`, `falseProgress.ts`, `interventionEvidence.ts`, `athleteIntelligence.ts`, `athleteDrillExposure.ts`, `behaviourObservations.ts`, `blockReview.ts`, `independentExecutions.ts`, `pressureContactSteps.ts`, `progressionSuggestions.ts`, `sessionAutoClose.ts`, `sessionStartEnd.ts`; routes `app/api/pilot/training-attempts/route.ts`, `app/api/pilot/coach/athlete-intelligence/route.ts`, `app/api/pilot/coach/transfer-check/route.ts`; screens `app/coach/attempt-log/page.tsx`, `components/AthleteAttemptLog.tsx`, `components/AthleteWorkspace.tsx`, `components/CoachIndependentMarker.tsx`; pure `src/lib/attemptRecovery.ts`, `src/lib/missToMake.ts`. This lane changes none of them except: `attemptRecovery.ts` (two words `export` and one shared comparison, behaviour unchanged, section 4) and one mount line in `page.tsx`. Intervention evidence (`interventionEvidence.ts`) is not read or changed.

## 2. What one entry holds, and its words

One entry per missed attempt (RECOVER-1's misses, newest first), for the athlete on screen. "Missed" = RECOVER-1's `missed`.

- **The miss**: RECOVER-1's own line format: `Missed · 8 reps (target 10 reps) · Session · Dec 3, 4:10 PM`.
- **Best before this miss**, over attempts at the same thing (RECOVER-1's `sameThingKey`) strictly before the miss, in the rows loaded:
  - *hardest target made*: among `made` attempts, the hardest target by the stored direction (higher for `at_least`, lower for `at_most`);
  - *best result*: among `made`, `missed` and `measurement` attempts with an achieved value, the best by the stored direction.
  - Each is shown with its date (the first attempt that recorded it). Words: `Best recorded before this miss in these attempts: hardest target made 9 reps (Dec 1) · best result 9 reps (Dec 1)`; a part with nothing reads `none recorded`.
  - Disputed and partly done attempts are neither (RECOVER-1's rule): their values set no best and cannot go beyond one; they are listed as attempts in between.
- **Beyond it**: the first later attempt at the same thing that either is `made` at a target strictly harder than the hardest target made before, or has a result strictly better than the best result before (made, missed or measurement). Equal is not beyond.
  - Found: `Went beyond the best recorded before this miss: harder target made · 12 reps (target 12 reps) · Dec 7 · 2 attempts later, 4 days later` (the way is `harder target made`, `better result`, or both; a better result on a missed target reads `better result (target missed)`).
  - Not found: `Not yet beyond it · 3 attempts since` (or `Not yet beyond it` with none since).
  - No best before: `No best recorded before this miss in these attempts, so nothing to go beyond`.
- **In between**: the attempts at the same thing after the miss and before the one beyond (all since, when none is beyond), oldest first, in CHANGED-1's short form: `In between: missed 7 reps (target 10 reps), partly done 9 reps (target 10 reps)`; or `In between: no other attempts at this`.

Section heading and intro (copy may change with Jason, per the UI rule):
`After a miss: beyond the best recorded before it`. "Each missed attempt below, this athlete's best at the same metric and place recorded before it, and the first later attempt that went beyond that best. From this athlete's newest 50 attempts: a best recorded before them is not counted. Disputed and partly done attempts set no best and do not count as going beyond it. What happened, not why."

No cause, score, rate, average, verdict, flag or label of the athlete; no comparison with any other athlete or coach; no AI; nothing written. Rows without their reviewed result: `Not shown: these attempts came without their reviewed result.` (RECOVER-1's words and rule, `components/CoachAttemptRecovery.tsx:76-86`).

**Plan choice P1 (INFERRED; Overwatch may change it in the GO):** a measurement (an attempt with no target) counts toward and can go beyond the *best result*, because it is an achieved value at the same thing with the same stored direction; it never counts as a target made. Recommended. Alternative: results from made and missed attempts only.

## 3. Who reads and writes

- **Reads**: nobody new. The section renders only the rows the coach attempt log already loaded (no fetch of its own), behind the page's gate (`coach`, `admin`) and the GET's `requireRole` plus `assertActorCanAccessAthlete`, org-scoped by `principal.organizationId`. The pure function also keeps only rows whose `athlete_id` is the athlete on screen (as CHANGED-1 does).
- **Athletes and families**: see nothing new. `AthleteAttemptLog.tsx` and `AthleteWorkspace.tsx` are not touched; parents have no attempts read (`route.ts:17-22`).
- **Writes**: none. No warning, gate or block is added. No ranking.

## 4. What will be built (one PR, this one)

1. `src/lib/attemptRecovery.ts`: `export` on `sameThingKey`; a new exported `byDirection(direction, a, b)` (positive when `a` is harder/better than `b` by the stored direction, `null` for an unknown direction or a missing value), and `atSameOrHarderTarget` rewritten to use it with identical results. `attemptRecovery.test.ts` is not edited and must stay green; RECOVER-1's and CHANGED-1's output is unchanged.
2. `src/lib/beyondBest.ts` (new, pure): `buildBeyondBestEntries(rows, athleteId)` over `buildRecoveryEntries`, `classifyAttempt`, `sameThingKey`, `byDirection`, `gymDaysBetween`. No second pairing, ordering or direction rule.
3. `components/CoachBeyondBest.tsx` (new): the section in section 2, design-system classes as the two sections beside it.
4. `app/coach/attempt-log/page.tsx`: one import and one mount line after `CoachMissToMake`, same condition.

## 5. File allowlist

- `apps/web/src/lib/attemptRecovery.ts`
- `apps/web/src/lib/beyondBest.ts` (new)
- `apps/web/src/lib/beyondBest.test.ts` (new)
- `apps/web/components/CoachBeyondBest.tsx` (new)
- `apps/web/components/CoachBeyondBest.test.tsx` (new)
- `apps/web/app/coach/attempt-log/page.tsx`
- `apps/web/app/coach/attempt-log/page.test.tsx`
- `docs/current/GAIN1_PLAN.md` (this file)

No route, no role or gate change, no migration, no navigation or registration file.

## 6. The named test

`cd apps/web && npx jest src/lib/beyondBest.test.ts` — pass/fail. It covers: harder target made; better result on a made and on a missed attempt, both directions (`time_seconds` is `at_most`); equal is not beyond; disputed and partly done set no best and are not beyond, and are listed in between; a measurement counts toward best result (P1); no best before; another athlete's rows and another metric, context or direction left out; coach-corrected values used; days in gym days. Run beside it, unchanged and green: `src/lib/attemptRecovery.test.ts`, `src/lib/missToMake.test.ts`, `components/coachAttemptRecovery.test.tsx`, `components/CoachMissToMake.test.tsx`, plus `components/CoachBeyondBest.test.tsx` and `app/coach/attempt-log/page.test.tsx`.

## 7. Size

About 270 changed lines outside tests (library ~110, component ~140, `attemptRecovery.ts` ~15, page 2), plus this plan file. One PR; no split.

## 8. New routes, migrations, questions

- New route: none. Migration: none (`MIGRATIONS: NONE`). New table: none.
- Questions: none. Checked against `docs/current/OWNER_DECISIONS.md` (searched "best", "beyond", "CAP-G-013", "RECOVER-1", "CHANGED-1"), `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md`, `docs/current/RECOVER1_PLAN.md`, `docs/current/CHANGED1_PLAN.md` and this brief. P1 is a plan choice for Overwatch, not a question for Jason.
