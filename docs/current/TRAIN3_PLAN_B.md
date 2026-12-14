STATUS: WAITING-FOR-OVERWATCH

# TRAIN-3 PR b plan: staff can move a training gap on (22C-F8)

Read-only plan; nothing built. Checked at origin/main 41defc8 (TRAIN-3 PR a #2600 merged). OBSERVED = read in code.

## Finding at origin/main
22C-F8 CONFIRMED (OBSERVED). `pilot.progression_gaps.status` is only ever written to `'assigned'`, by `assignDrill` (`apps/web/src/server/pilot/progression.ts` ~520, inside its transaction); `createProgressionGap` inserts the default `'identified'`. No other `update pilot.progression_gaps` exists in `src` or `app`. The coach page only shows the status as words (`app/coach/progression-intelligence/page.tsx` ~1393).

## What the schema already allows (no migration)
`status in ('identified','assigned','in_progress','completed','deferred')` (`infra/azure/pilot_slice_postgres_progression_migration.sql` line 48). The gap-recovery migration only widens `gap_type` (recovery, life_skill); status is untouched. Readers already treat `completed` and `deferred` as closed: `passbook.ts` ~857 (`status not in ('completed','deferred')`); `coachIntelligence.ts` ~153 counts only `'identified'`. `in_progress` has no meaning anywhere and no writer; I will not add one.

## Proposed fix
- One-action route, as A-FIN-06 did for cancel (not a generic status PATCH): `POST /api/pilot/progression/gaps/status` with `gap_id`, `athlete_id`, `action` in `defer | complete | reopen`.
- Transitions, applied by a conditional update inside one transaction with the row read `for update`: `defer` and `complete` from `identified`, `assigned` or `in_progress`; `reopen` from `deferred` only, to `identified` (or `assigned` when the gap still has an open assignment). `completed` is final, like a cancelled assignment. Anything else is a 409 with a plain sentence.
- Who: same pair as the gaps POST and assignment cancel: `requireRole(['coach','admin','organization_admin'])` plus `assertActorCanAccessAthlete`; another gym's or unreachable athlete's gap answers hidden-not-found. No role or gate edited; the new route is added to `apiRouteInventory.json` (a registration file).
- One `pilot.audit_events` row per move on the same transaction: event_type `update` (legal, no migration), entity_type `progression_gap`, details from/to status, actor, athlete. Same pattern as PR a.
- The gap's drill assignments are not touched (their own states and the cancel route stay as they are).
- Coach page: one small control per open gap card (Defer, Done, and Reopen on a deferred one), plain words, no new warning, no AI, 55px tap floor.

## File allowlist and size
`progression.ts` (new `moveProgressionGap`), new route `app/api/pilot/progression/gaps/status/route.ts` + its test, `apiRouteInventory.json` (one line), a new pg test `progressionGapMove.pg.test.ts` registered with one `test:migrations` line in `package.json`, and `app/coach/progression-intelligence/page.tsx` (control only). About 220 changed lines outside tests.

## Named test
`progressionGapMove.pg.test.ts` (real embedded Postgres): defer, complete and reopen each write the new status and one audit row; completed cannot move; another organization's gap reads as not found; an `assigned` gap reopens to `assigned` when an open assignment exists. Negative control: the same cases against origin/main fail (no writer exists).

## Collision: stop condition
The coach progression-intelligence page is queued for DRILLLOG-1 and 6F-F11. I will not edit it before they merge. Server, route and tests do not touch it, so they can go first.

QUESTION FOR App Overwatch: how should the gap control reach the coach page given DRILLLOG-1 and 6F-F11 hold it?
- A (Recommended): build the server, route and tests now as PR b (about 150 lines); add the page control as PR c after DRILLLOG-1 and 6F-F11 merge. Pros: no collision, work not idle. Cons: staff cannot use it until PR c.
- B: hold all of PR b until the page is free. Pros: one PR. Cons: idle time.
- C: put the control in a new component file the page imports with a two-line hunk, merged in by hunk. Pros: smallest overlap. Cons: still touches the held file.
Second, a rule the code cannot settle: is `completed` final, and may a deferred gap reopen? Recommended: completed final, deferred may reopen (as above). Alternative: no reopen at all (matches the assignment-cancel ruling OD-2026-09-22 "no undo or reopen").
Checked, not answered in: docs/current/OWNER_DECISIONS.md (no ruling on closing, deferring or reopening a gap; OD-2026-10-05-024 covers completions only), AGENT_KERNEL.md, CLOUD_LANE_RULES.md, this brief.

MIGRATIONS: NONE
