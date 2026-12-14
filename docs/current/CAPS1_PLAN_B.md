# CAPS-1 PR b plan: the training card counts every session and dates "since" from the first one (19E-F1)

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO". PR a merged as c732825e.

## Confirmed at origin/main c732825 (OBSERVED, file:line under apps/web)

- **19E-F1 confirmed.** `app/api/pilot/sessions/list/route.ts:21` reads with `parseSafeLimit(..., 200, 500)` and `:34` returns `getSessionsByAthlete(..., { limit })`, newest first. `components/AthleteWorkspace.tsx:2089` (`loadTrainingCard`) sends no limit, so it gets the newest 200 rows. `components/TrainingCard.tsx:128` counts `completed_flag` over the rows handed in (`completed`), `:130` takes `ordered[0].date` as the first session (the "since" line at `:228` and the anniversary at `:185-190`), and `:131-135` computes the hidden-stamp count from the same rows. Past 200 sessions the count stops at the completed ones among the newest 200, so the 233 milestone (`MILESTONES`, `:79`) can never be reached, "since" and the anniversary date are those of the 200th-newest row, and the milestone ceremony reads the capped count.
- The card's `trainingSessions` state (`AthleteWorkspace.tsx:1355`) feeds only `TrainingCard` (`:4926`); the other two reads of this route (`:2163`, `:2555`) are separate and unchanged.
- Callers of the route that are not the card (`ParentDigest`, `CoachWorkspace`, `ThenAndNow`, `CoachIndependentMarker`, `AdminAthleteCoachNotes`) send no `summary` and see the same body as today.

## Fix

1. **Route** (opt-in, `?summary=1`): after the unchanged role and access checks, one aggregate read scoped by `organization_id` and `athlete_id`: `count(*) filter (where completed_flag)`, `count(*)` and `min(date)` over `pilot.sessions`. The answer is `{ items, summary: { completed_count, total_count, first_session_date } }`. Without `summary=1` the body is exactly today's `{ items }`. `items` and the family/staff shaping (`toFamilySession`) are unchanged. The summary carries two counts and a date: nothing an athlete or coach cannot already read from the rows they get.
2. **Card.** New optional prop `summary`. When present, `completed` is `completed_count`, "since" and the anniversary use `first_session_date`, the hidden-stamp line uses `total_count` minus the stamps shown, and the empty card shows only when `total_count` is 0. Without it, behaviour is unchanged (rows only), so a failed or older server answer falls back to today's card and "could not be read" stays as it is.
3. **AthleteWorkspace sessions hunk only** (`loadTrainingCard`, `:2078-2112`, and passing the prop at `:4926`): request `limit=60&summary=1` (the card draws at most `maxStamps` = 60 stamps, so it no longer pulls 200 rows), keep the summary in state, pass it. No other hunk.

## Not changed (OBSERVED)

`requireRole(['organization_admin','coach','athlete'])`, `assertActorCanAccessAthlete`, the lazy auto-close sweep and its position, the family/staff row shaping, and the shape for every other caller. No role, gate, reader or consent line moves; no new warning (the card's existing "could not be loaded" line is unchanged); no AI. Nothing in OWNER_DECISIONS.md is reversed.

## File allowlist

`app/api/pilot/sessions/list/route.ts` (+ `route.test.ts`), `components/TrainingCard.tsx` (+ `trainingCard.test.tsx`), `components/AthleteWorkspace.tsx` (`loadTrainingCard` and the `TrainingCard` props only; merge origin/main in before READY), and a test for the workspace hunk if one exists for it. No migration.

## Named test

`npx jest --runInBand app/api/pilot/sessions/list/route.test.ts components/trainingCard.test.tsx components/trainingCardCeremony.test.tsx`. Cases: with `summary=1` the route returns the counts and earliest date from the aggregate for the checked athlete and org, after the access check (a refused athlete never reaches it); without it the body is `{ items }` only; the card with a summary of 240 completed and 60 rows shows 240, reaches the 233 seal and says "since" the summary's first date; the hidden-stamp line counts from `total_count`; a card with 0 total shows the empty card; with no summary it behaves as before. Negative control: the same cases against origin/main's source must fail. A real-database check of the aggregate would need a pg suite; I add one to `sessions` pg tests only if embedded PostgreSQL runs here, otherwise the declaration says UNIT and PARTIAL.

## Size

About 110 changed lines outside tests. Under 400.

## Notes

- Open-PR file check: #2611 holds `AthleteWorkspace.tsx` (other hunks); no open PR holds `TrainingCard.tsx` or the sessions list route. I touch only the sessions hunk and merge origin/main in before READY.
- Questions: none. Checked, not answered in: OWNER_DECISIONS.md, CLOUD_LANE_RULES.md, this brief.
