# DATAFIX-1 PR a plan (read-only; no code yet)

Checked at origin/main 322eeff (the brief cites 3cd90091; the files below are unchanged between the two).

## 25D-F7 empty stored value shows as 0: CONFIRMED, OBSERVED
- `apps/web/src/server/pilot/assessmentResults.ts:519` `toEntry`: `Number(isJump || isTimed ? result.value : result.level)`. `Number(null)` and `Number('')` are 0, so a stored null or empty value becomes 0; only a missing key (undefined) gives NaN. `:528` does the same for `shuttle`, `:539` for `best_of`.
- `app/api/pilot/athlete/assessments/route.ts:50` `hasNumber` only tests `Number.isFinite`, so the 0 passes; `:69-71` and `:166` then show it.
- Fix: a small `readNumber(raw)` in assessmentResults.ts returns NaN for null, undefined, empty or blank text, else `Number(raw)`. `value` and `shuttle` use it (`shuttle` null when empty); `best_of` falls back as before. The route's existing `hasNumber` then leaves the entry out. A real stored 0 stays 0.
- Same defect, outside the allowlist, NOT touched: `mobilityTests.ts:365` `Number(result.value)`. Question below.

## 25D-F8 new test date reuses the old save key: CONFIRMED, OBSERVED
- `app/coach/test-day/page.tsx:291-292` `key = pending.current?.key ?? newKey()`; the pending record `{ key, uncertain }` (`:125-130`) has no date, and `:368` `setDate` does not touch it. `testDay.ts:139-147` hashes the cell and save ids from the organization, the key, the athlete and the measure, not the date, so an unanswered save on date A retried on date B is the same save: the server answers from date A or refuses.
- Fix (page only): the pending record also stores the date it was started for. A save whose date differs from the pending date takes a new key; the old record is replaced (the old save keeps its key on the server; it is simply not retried from this tab). `readPending` accepts an older record without a date by treating it as not matching, so one stale record cannot be reused for a date nobody chose. testDay.ts is not changed.

## 25D-F9 one open skill gap hides every other failing skill: CONFIRMED, OBSERVED
- `src/server/pilot/progressionSuggestions.ts:238` `if (openTypes(failure.athlete_id).has('skill')) continue;`. `getOpenGapTypes` (`:~520`) returns gap_type per athlete only, so any open skill gap hides every transfer suggestion of that athlete. A confirmed Rule 4 gap stores `detected_from = deterministic_rule:transfer_check_failed` and `detection_data.metric_kind` (page.tsx:517-518), so its own skill is known.
- Fix: a new query returns, per athlete, the metric_kinds of open (identified, assigned, in_progress) gaps of rule transfer_check_failed; `deriveSuggestions` takes it as a new optional last parameter (default empty; existing callers and the off-limits suggestions route compile unchanged). Rule 4 skips a failure only when its own metric_kind is in that set. Other rules still use `openTypes` unchanged.
- Open point (question below): an open skill gap recorded by hand has no metric_kind.

## Allowlist
assessmentResults.ts, app/api/pilot/athlete/assessments/route.ts (only if the route needs a change; likely none), app/coach/test-day/page.tsx, testDay.ts (likely none), progressionSuggestions.ts, their tests, this plan file. Not AthleteAssessmentResults.tsx, retestTraining.ts, the progression/suggestions route.

## Split, size, tests
Three PRs, each its own plan and GO, in this order: a = F7, b = F8, c = F9. Each about 30-60 changed lines outside tests. Named tests: a `assessmentResults` empty-value case plus `athlete/assessments/route.test.ts`; b `app/coach/test-day/page.test.tsx` new-date-new-key case; c `progressionSuggestions.test.ts` other-skill case. Each run against origin/main source as the negative control. No role, gate, reader, audit or migration change. This plan PR carries PR a; PRs b and c get their own plans after a merges.

## QUESTIONS
QUESTION FOR App Overwatch: for F9, what should an open skill gap recorded by hand (no metric named) hide?
A (recommended): nothing for Rule 4, since its skill is unknown and the rule says its own skill only.
B: every transfer suggestion of that athlete, as today (keeps the bug for those gaps).
Checked, not answered in: docs/current/OWNER_DECISIONS.md (search "open gap", "skill gap"), CLOUD_LANE_RULES.md, this brief.

QUESTION FOR App Overwatch: F7's twin, `mobilityTests.ts:365`, is outside the allowlist. Add it to PR a, or leave it for another lane?
A (recommended): add it to PR a (one line plus a test).
B: leave it; DATAFIX-1 stays to the listed files.
Checked, not answered in: the brief's allowlist and open-lane list (mobilityTests.ts is on neither).
