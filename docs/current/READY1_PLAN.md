# READY-1 plan: check-ins beside learning, day by day (CAP-J-013 "Readiness to learn")

Lane READY-1, started by App Overwatch 2026-12-09. Plan only: nothing is built until a PR comment starting "OVERWATCH: GO".
Source of the gap: docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md line 87 (CAP-J-013, PARTLY): "Missing: No readiness-to-learn construct or coach view named for learning; wellness items are read separately, never blended (wellnessTrend.ts:19-25)."

Labels: OBSERVED (read in code at the cited file:line on main 7a4c6e9), INFERRED, UNVERIFIED. Paths are under `apps/web/` unless they start with `docs/`.

## 1. What already exists (OBSERVED)

### The check-in record (pilot.athlete_check_ins)
- One row per athlete per gym day (`on conflict (organization_id, athlete_id, checked_in_on) do nothing`, src/server/pilot/athleteCheckIns.ts:236). Nine 1-5 items (energy, soreness, focus, hydration, motivation, mental_clarity, stress, nutrition_compliance, mood; WELLNESS_COLUMNS :71-81), sleep_hours (a quantity), a free-text note. A skipped item is null, never defaulted (:30-31).
- What each number means, and which end is good, is src/shared/wellnessScales.ts:59-110 (question, five anchors, direction). Its header: "NOT A READINESS SCORE ... Never display these values on any GREEN/YELLOW/RED scale or blend them with the readiness board" (:25-28).

Every reader of the record today:
| Reader | What it reads | Who reaches it |
|---|---|---|
| athleteCheckIns.ts `getTodayCheckIn` (:306) | one athlete's whole row for the gym's today | GET /api/pilot/coach/athlete-check-in (requireRole coach, organization_admin, admin + assertActorCanAccessAthlete; route.ts:55-63), shown in CoachWorkspace's wellness panel (CoachWorkspace.tsx:2257, words at :808-885); the athlete's own GET /api/pilot/athlete/check-in |
| athleteCheckIns.ts `listRecentCheckIns` (:335) | one athlete's newest N rows, all columns | GET /api/pilot/coach/athlete-sleep-trend (same three roles + assertActorCanAccessAthlete; returns day + sleep_hours only, route.ts:24-37), shown by CoachAthleteRecords.tsx:80-86; the athlete's own check-in route (route.ts:51) |
| athleteCheckIns.ts `listAthleteIdsCheckedInToday` (:318) | ids only | readiness board `checked_in_today` (readiness-board/route.ts:18-22) |
| wellnessTrend.ts `getWellnessWindows` (:85) | energy and soreness averages, each item on its own, by window | progressionSuggestions.ts:544 ("Load up, wellness down"), coach progression page |
| formulas/checkInBaseline.ts | copies five answers into numeric observations for the personal baseline (MVP-09) | coach/org admin/admin via assertActorCanAccessAthlete; parents excluded (privacyTiers.ts:445-466) |
| sessionAutoClose.ts:144 | `created_at` only, as a last-activity time | session auto-close job |

Privacy tier (privacyTiers.ts:445-466, the entry for answers copied from the check-in): "Same readers as the check-in answers themselves: the athlete (their own), and coach / organization admin / admin through assertActorCanAccessAthlete ... PARENTS READ NONE OF IT ... check-in answers have no parent surface". The tier doctrine for athlete_record: "Role alone is never enough" (privacyTiers.ts:95-101).

### Learning records (OBSERVED)
- **Training attempts** (pilot.training_attempts via pilot.v_training_attempts_effective). Reader `listAttempts(org, athlete, {limit})`, newest first, limit 1-200 (trainingAttempts.ts:276-293). Reached by GET /api/pilot/training-attempts (requireRole coach, organization_admin, admin, athlete + assertActorCanAccessAthlete; route.ts:24-46) and athleteIntelligence.ts:172. Shown on /coach/attempt-log (page.tsx), with "After a miss" (CoachAttemptRecovery.tsx) and miss-to-make (CoachMissToMake.tsx) beside it. The attempt log's words: `{achieved}{unit} / target {target}{unit}`, verdict `made` / `missed` / `measurement`, `partly done` for a FAIL-1 mark, `{context}` and time (attempt-log/page.tsx:66-120, 215-260); a coach correction is shown beside, never over (:255-256). The made / missed / measurement / partly done / disputed rule, using the effective (reviewed) verdict, is `classifyAttempt` in src/lib/attemptRecovery.ts:63-78.
- **Independent execution marks** (pilot.independent_executions, CAP-F-013). Reader `listIndependentExecutions(org, athlete, 'staff' | 'family')` (independentExecutions.ts:256-270). Reached by GET /api/pilot/achievements/independent (readers coach, organization_admin, admin, athlete, parent + assertActorCanAccessAthlete; route.ts:39-66). Shown by CoachIndependentMarker.tsx under the heading "Did it on their own" (:172).
- Other coach-written records (behaviour observations, CONF-1 confidence, RESET-1, FRUST-1, partly-done text) are staff words about the child, not records of what was done; left out of this lane.

### What is missing
No staff view puts one athlete's check-in answers for a day beside what was recorded for learning that day. The coach can see today's whole check-in, 14 days of sleep hours, and attempts and marks on their own pages, but never the days side by side.

## 2. What an entry holds, and its proposed words (PROPOSED copy; the UI may change it later, AGENT_KERNEL "nothing in the UI is tied down")

A section in the coach's selected-athlete view, beside the Sleep Trend:

- Heading: **Check-ins beside learning, day by day**
- Line under it: "What {name} answered on their own check-in each day, every 1-5 answer on its own scale in the words they picked it by and sleep in hours, beside what was recorded for learning that day. They were recorded the same day; nothing here says one caused or predicts the other."
- Window: the last 14 gym days, today included. Days with neither a check-in nor a learning record are not listed; the line "Days with no check-in and nothing recorded for learning are left out." says so. None at all: "No check-ins and nothing recorded for learning in the last 14 days."
- One entry per listed day, newest first, headed by the gym date (formatGymDateShort):
  - **Check-in**: each answered item, in WELLNESS_SCALES order, as the question the athlete read, the number, "of 5" and the anchor: "How focused do you feel? 4 of 5 — Sharp". Sleep as hours: "Sleep: 7.5 hours". Skipped items on one line: "Not reported: Mood, Stress" ("Not reported" is the owner's wording already used at CoachWorkspace.tsx:808). A check-in saved with no answers lists every item, sleep included, under "Not reported" (the reviewer's point: the owner's wording says what the record holds, not what the athlete did). No row: "No check-in recorded this day." The check-in's free-text note is NOT shown (not an item on a scale; the sleep-trend route leaves it out the same way).
  - **Recorded for learning**: each attempt that day, oldest first, in the attempt log's words: "8 reps / target 10 reps — missed · Open floor · 6:42 PM"; "measurement" when there is no target; "partly done" for a FAIL-1 mark; a coach correction beside the source numbers: "coach correction: 10 reps / target 10 reps — made"; a dispute: "disputed by a coach". Each independent mark that day: "Did {drill name} on their own for the first time · marked by {name}". None: "Nothing recorded for learning this day."
  - If 200 attempts were read and the oldest of them is inside the window: "Only the newest 200 attempts were read, so earlier days here may hold more attempts than are listed."
- Load states reuse CoachAthleteRecords.tsx's own sentences: loading, the 403 sentence (:59), and the failed-read sentence that is "not a statement that nothing is recorded" (:60) with Try again.

Never shown: a readiness score, a composite or average of items, a threshold, colour band, verdict or label, a ranking or comparison with another athlete, "because", "ready", or any AI text. Each item stays its own line; no number is computed from any check-in value.

## 3. Who reads and writes
- **Reads:** coach, organization_admin, admin, through the same two gates every existing staff check-in read uses: `requireRole(principal, ['coach','organization_admin','admin'])` then `assertActorCanAccessAthlete(principal, athleteId)` (athlete-sleep-trend/route.ts:29-34). The organization is the principal's, never a parameter. These roles already read every record the view shows (check-ins: athlete-check-in route; attempts: training-attempts route; marks: achievements/independent route). INFERRED: no new audience; the view widens what a coach sees on one screen in time (14 days of all items, where today the coach sees all items for today and sleep for 14 days, and five items as baselines on /coach/athlete-intelligence), not in who sees it.
- **Athletes, parents, board, platform_owner:** refused at requireRole (403). Athletes and families see nothing new.
- **Writes:** none. GET only.

## 4. What will be built (one PR)
1. `app/api/pilot/coach/learning-days/route.ts` (new, GET). Gates above, in that order, before any read. Calls only the existing readers: `listRecentCheckIns(org, athlete, 14)` (one row per day, so the 14 newest cover the 14-day window), `listAttempts(org, athlete, { limit: 200 })`, `listIndependentExecutions(org, athlete, 'staff')`. Returns a projection with no ids, names of the athlete, notes, review reasons or partial text: `{ from, to, check_ins: [{checked_in_on, sleep_hours, <nine items>}], attempts: [{attempted_at, metric_kind, direction, context_type, target_value, achieved_value, made, review_state, corrected_target_value, corrected_achieved_value, corrected_made, effective_target_value, effective_achieved_value, effective_made, partly_done}], attempts_truncated, independent: [{performed_on, drill_name, marked_by_name}] }`, rows outside the window dropped. Today is the gym's day (gymDayIso), not the server's.
2. `src/lib/learningDays.ts` (new, pure): the 14-day window, grouping by gym day (attempts by `gymDayIso(attempted_at)`, marks by `performed_on`, check-ins by `checked_in_on`), and the sentences in section 2. Outcome by `classifyAttempt` (imported from attemptRecovery.ts, not changed).
3. `components/CoachLearningDays.tsx` (new): fetches the route for the selected athlete, renders section 2.
4. `components/CoachAthleteRecords.tsx`: mount the section inside `CoachAthleteHistory`, after the Sleep Trend (about 8 lines).
5. `src/server/pilot/apiRouteInventory.json`: one entry for the route (shared add-a-line file; origin/main merged in before READY).

Not changed: athleteCheckIns.ts, wellnessTrend.ts, wellnessScales.ts, trainingAttempts.ts, independentExecutions.ts, attemptRecovery.ts, AthleteCheckInPanel.tsx, CoachWorkspace.tsx, the attempt log page and its components, every existing route. No privacyTiers.ts change (no new table or field). No navigation file.

## 5. File allowlist
- apps/web/app/api/pilot/coach/learning-days/route.ts (new)
- apps/web/app/api/pilot/coach/learning-days/route.test.ts (new, test)
- apps/web/src/lib/learningDays.ts (new)
- apps/web/src/lib/learningDays.test.ts (new, test)
- apps/web/components/CoachLearningDays.tsx (new)
- apps/web/components/coachLearningDays.test.tsx (new, test)
- apps/web/components/CoachAthleteRecords.tsx (mount)
- apps/web/src/server/pilot/apiRouteInventory.json (one entry)
- docs/current/READY1_PLAN.md (this plan)

## 6. The named test (pass/fail)
`cd apps/web && npx jest --runInBand --runTestsByPath src/lib/learningDays.test.ts app/api/pilot/coach/learning-days/route.test.ts components/coachLearningDays.test.tsx`
It passes only if: athlete, parent, board and platform_owner get 403; another gym's athlete, a soft-deleted athlete and an unknown id are refused before any check-in, attempt or mark is read; the organization comes from the session; the response carries no note, review reason, partial text, athlete name or account / attempt / mark id; each check-in item is rendered on its own line with its own anchor and no number is computed from check-in values (no average, total or score); a skipped item reads "Not reported"; an attempt after midnight UTC but before midnight at the gym lands on the gym's day; rows outside the window are dropped; the page text never contains "because", "ready", "readiness", "score" or "predicts" except in the one same-day sentence. Plus the existing route-inventory convention test and CI.

## 7. Size
About 400 changed lines outside tests: route ~80, lib ~150, component ~140, mount ~8, inventory ~28. One PR. If the build runs over, the independent-marks part is cut (attempts stay).

## 8. Route, roles, migration
- New route: GET /api/pilot/coach/learning-days — roles coach, organization_admin, admin; gate requirePrincipal + requireRole + assertActorCanAccessAthlete. No other route, role or gate changes.
- New table: none. Migration: none. MIGRATIONS: NONE.

## 9. Files other open PRs hold
Checked 2026-12-09 against #2531, #2530, #2479, #2408, #2364: no overlap except apiRouteInventory.json with #2530 (shared add-a-line file; both sides kept). GAIN-1 and ADAPT-1 had no PR yet; this lane does not edit the attempt log page, its components or attemptRecovery.ts (import only). Re-checked before the build push.

## 10. Questions
None. Checked, not answered elsewhere but answered by the brief and code: who reads (the brief: "staff roles that already read them, with the same gates"; OD-2026-10-05-024 ruling 2 as cited at athlete-check-in/route.ts:20-24; privacyTiers.ts:445-466); no blending (wellnessScales.ts:25-28, wellnessTrend.ts:19-25); "Not reported" wording (CoachWorkspace.tsx:678-680, owner wording 2026-09-22). Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched "readiness to learn", "CAP-J-013", check-in visibility, composite), docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md, this brief.
