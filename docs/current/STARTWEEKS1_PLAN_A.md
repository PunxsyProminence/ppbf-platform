# STARTWEEKS-1 PR a plan: the coach types the weeks for a block with no week count

Read-only plan. No code in this PR until "OVERWATCH: GO".

## Source
AI decision D8 (23E-F2, Q-DC-2) of 2026-12-11, made by two AI reviewers who read main at 1e1478a9 and ran nothing. It is an AI decision under Jason's words of 2026-12-11 ("i am going to let AI finsih an approve everything, ill review everything at the end of the build"), not his own ruling. Checked again at origin/main f719317.

## Finding, confirmed at origin/main (OBSERVED)
- `apps/web/src/server/pilot/athleteTrackStart.ts:146-157` (`planBlockDates`; the brief cited 134-156 on older main): a block with `weeks` null throws `TRACK_BLOCK_WITHOUT_WEEKS`. Called at `:260` before any write, so Start always refuses on such a plan.
- `apps/web/seed-data/training-tracks/seed_track_blocks.csv`: only `trk_89c3ba325a7e0d` (Block Templates) has empty `weeks`, on both its blocks ("3-4 weeks" is only in the titles). The other five plans have counts.
- OD-2026-11-28-012 ruling 1: Start works for all six plans. No ruling blocks the fix; no CONFLICT. OD-2026-10-04-014 (under-18 tick) already applies to this plan (`startableTracks.ts`, `carriesLoadOrTaper: true`) and is untouched.

## Fix
1. **Server, `athleteTrackStart.ts`.** New optional input `blockWeeks`, a map of track block id to a whole number of weeks, 1 to 52.
   - Used only for blocks whose stored `weeks` is null. A stored count is never overridden: a typed value for a counted block, or for a block not in this plan, is refused (`TRACK_WEEKS_NOT_ALLOWED`), nothing written.
   - An uncounted block with no typed value is refused with `TRACK_BLOCK_WITHOUT_WEEKS` as now, now carrying the list of uncounted blocks (id, order, title) so the screen can ask.
   - The typed weeks set that athlete's block dates (`ends_on`, and the next block's `starts_on`). That is what is stored on the athlete's blocks. `pilot.track_blocks` and the shared plan are never written.
   - The audit row keeps its fields and gains one count, `weeks_typed_blocks`. No titles, no dates of birth.
   - Roles, athlete reach, the tick, the repeat checks and the transaction are unchanged. The repeat check by original day runs on stored rows, so a repeat is returned as before.
2. **Route, `class-plans/start/route.ts`.** Reads optional `block_weeks`, an object of id to a real integer; anything else is refused. Catches the weeks-needed error and returns its blocks list beside the existing error and code. No role, gate or inventory line changes.
3. **Screen, `StartOnPlan.tsx`.** When the server answers `TRACK_BLOCK_WITHOUT_WEEKS`, show one "Weeks for <block title>" number field for each uncounted block, with the line "Saved on this athlete's blocks only. The plan is not changed.", then send again with `block_weeks`. Start stays disabled until every field is a whole number. Same pattern as the load tick. No new warning.

## File allowlist (exact)
- `apps/web/src/server/pilot/athleteTrackStart.ts`
- `apps/web/app/api/pilot/coach/class-plans/start/route.ts`
- `apps/web/app/coach/class-plans/StartOnPlan.tsx`
- tests: `apps/web/src/server/pilot/athleteTrackStart.pg.test.ts`, `apps/web/app/api/pilot/coach/class-plans/start/route.test.ts`, `apps/web/app/coach/class-plans/StartOnPlan.test.tsx`

Not touched: `http.ts`, `errors.ts`, `startableTracks.ts`, `apiRouteInventory.json` (no new route), migrations, `page.tsx`, the seed CSV.

## Named test
`npm run test:migrations:athlete-track-start` (real Postgres), new cases:
- Block Templates stand-in with two uncounted blocks plus typed 3 and 4: starts, dates run 21 then 28 days back to back; `pilot.track_blocks.weeks` still null after.
- Without typed weeks: refused, nothing written, error lists both blocks.
- Typed value for a counted block, a foreign id, 0, 2.5 or 53: refused, nothing written.
- Adult and under-18 with and without the tick: unchanged.
- A repeat start with the same typed weeks writes nothing.
- Audit row carries the count and no title.

Plus the route and screen tests. Negative control: the same cases run against origin/main's source and recorded failing.

## Edge case, stated
A repeat start sent with no typed weeks on an uncounted plan is refused for missing weeks rather than returned as already started (dates are planned before the repeat check). The screen always resends the weeks, so this only affects a hand-made request. Not changed here.

## Questions
None. Checked, not answered in: OWNER_DECISIONS.md (OD-2026-11-28-012, OD-2026-10-04-014), CLOUD_LANE_RULES.md, the code above.

## Size
About 130 to 170 changed lines outside tests. One PR covers this item. MIGRATIONS: NONE.
Open PRs sharing these files: none (checked the open list, 2026-12-12).
