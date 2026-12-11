# ANALYTICS-1 PR a plan: one cutoff and the drill average in the window (25D-F4, 25D-F5)

Read-only plan. No code changes in this commit. Re-checked at origin/main 322eeff (brief cited 3cd90091).

## Findings confirmed at origin/main (OBSERVED)
- 25D-F4 CONFIRMED. `apps/web/src/server/pilot/performanceAnalytics.ts`: line 126 `cutoff = now - windowDays*24h`; sessions use `cutoffIso.slice(0,10)` (a UTC date, line ~131, bound at the sessions query); readiness uses the timestamp `cutoffIso` (`measured_at >= $3::timestamptz`); training days use `gymDayIso(cutoff)` (gym-local day). Three different cutoffs. `date >= (today - windowDays)` includes both end days, so a 7-day window counts 8 days. Midpoint (`windowDays/2`) has the same three-way split.
- 25D-F5 CONFIRMED. Same file, the assignments query (`from pilot.drill_assignments where organization_id = $1 and athlete_id = any($2)`): `avg_assignment_completion` has no date predicate, so it averages all history whatever window is chosen. Page text `app/coach/performance-analytics/page.tsx` ~484-486 says "over the window you pick" and the figure at ~608 is labelled "Drill completion" with no window.
- 25D-F3 CONFIRMED, goes in PR b (page). The effect at page.tsx ~453-473 has no guard: the answer for an earlier window can land after the newer one and overwrite `items`, `errorMessage` and `loading`.

## Split
- PR a (this one): performanceAnalytics.ts + performanceAnalytics.test.ts. F4 and F5 server side. About 60 changed lines outside tests.
- PR b (after a merges, own draft PR, own GO): page.tsx window effect (stale answer ignored) and the one header sentence; page.test.tsx. About 30 lines outside tests. Does not touch the empty-state hunk or the analytics/performance route (COACHREACH-1 #2609).

## Fix, PR a
- One window start day, in gym days: `today = gymDayIso(now)`; `startDay = today - (windowDays - 1)` days (calendar-day arithmetic on the date string, so DST cannot move it); a 7-day window is exactly today and the 6 days before it. Midpoint day = `startDay + floor(windowDays/2)`; early half is `< midDay`, late is `>= midDay`.
- Every count binds the same two day strings. sessions: `date >= startDay`. attendance: `attendance_date >= startDay` and the midpoint. readiness: `measured_at >= ($3::date::timestamp at time zone 'America/New_York')` (gym-local midnight; midpoint the same way), so a check-in is in or out by its gym day like everything else. The zone is the existing `GYM_TIME_ZONE`.
- F5: `avg_assignment_completion` averages only assignments with `assigned_at >= startDay` (gym-local midnight), still excluding cancelled. `active_assignments` and `open_gaps` stay current-state counts (not window numbers); PR b's page text says so.
- Unchanged: which athletes are read (caller's list), `organization_id = $1` on all five queries, RPE provenance filters, readiness validated-scope filter, no new scoring, ranking, warning or AI. No role, gate, route, migration or audit row touched. MIGRATIONS: NONE.

## Allowlist
apps/web/src/server/pilot/performanceAnalytics.ts, apps/web/src/server/pilot/performanceAnalytics.test.ts, this plan file. No other open PR lists these (checked the open draft list; ANALYTICS-1 is the only owner).

## Test (pass/fail), named
`cd apps/web && npx jest src/server/pilot/performanceAnalytics.test.ts`. New cases: all of sessions, readiness, attendance and assignments are bound to the same start day; a 7-day window at a fixed clock spans exactly 7 gym days; midpoint matches; the late-evening UTC-rollover case; the drill average is filtered by the window start. Negative control: the same cases run against origin/main's source and are expected to fail; output recorded in the PR.

## Size
Under 400 changed lines outside tests.

## Question
QUESTION FOR App Overwatch: which date puts a drill assignment "in the window" for the average? A: `assigned_at` (Recommended; the day the coach gave it, the only assignment-time column the table has besides `created_at` which is the same instant by default). B: `due_date` (null for some rows, would drop them). Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched analytics, window, drill, cutoff), CLOUD_LANE_RULES.md, this brief. I build A unless told otherwise in the GO.
