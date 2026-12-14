# RUNS-1 PR a plan: a past run opens its plan version; the run picker tells runs apart and reaches older ones (26C-F4, 26C-F5, 26C-F6)

Read-only plan. Re-checked at origin/main `cc8384a`. Line numbers are at that commit. 26C-F2 is PR b, planned after PR a merges (sketch at the foot).

## Confirmed at origin/main (OBSERVED)

- **26C-F4 CONFIRMED.** `apps/web/app/coach/session-scripts/page.tsx:974` prints `Plan version {run.script_version}` as plain text in the open plan's "Past deliveries" list; `apps/web/components/FinishedSessions.tsx:155-157` prints `(version N)` as plain text. Neither is a control. The API can already read that version: `GET /api/pilot/session-scripts?script_id=` (`app/api/pilot/session-scripts/route.ts:60-66`) calls `getSessionScriptWithDetail` (`src/server/pilot/sessionScripts.ts:191-197`), which reads one row by `script_id`, and each version is its own row (`listSessionScripts`, `:143-163`, picks the head by `lineage_id`/`version`). A run stores the `script_id` of the version it ran (`sessionScriptRuns.ts:515-530`, only the head may start).
- **26C-F5 CONFIRMED.** `apps/web/app/coach/development-blocks/page.tsx:2059-2064`: each option is `script_name — day`. `src/server/pilot/sessionBlockLinks.ts:332-337` selects only `run_id, script_id, script_name, delivered_on, run_state`. Two runs of one plan on one day read the same.
- **26C-F6 CONFIRMED.** `sessionBlockLinks.ts:328-331` `limit = 50`, `:346` `limit $2`; `app/api/pilot/coach/session-block-links/route.ts:98-101` calls it with no paging or filter; the page fetches once (`development-blocks/page.tsx:576`). The 51st newest run cannot be linked.

Nothing in the findings is already fixed.

## Fix

### 26C-F4: the version label opens that version, read only
- `FinishedSessions.tsx`: a new optional prop `onOpenVersion(scriptId, version)`. When given and the run has a `script_id`, "(version N)" becomes a button "Open version N". Without the prop (any other caller) the text stays as today.
- `session-scripts/page.tsx`: `openScript(scriptId, { pastVersion: true })`. A past version opens in the same plan panel with a line "Version N, as it was delivered. Read only." and none of the actions: no Start live delivery, Schedule a class, Edit, Retire or Bring back. Reading it uses the existing GET (same route, same roles, same projection); nothing new is read. The "Past deliveries" `Plan version N` label (`:974`) becomes the same button. Opening a plan from the list still opens the head with its actions, as today.
- Not touched: which runs are listed, who may read them, the runs route.

### 26C-F5: picker labels tell runs apart
- `listSelectableRuns` also returns `started_at` and the class title (`left join pilot.scheduler_classes`, the join `listSettledRunsForOrganization` already uses, `sessionScriptRuns.ts:1122-1128`) and `delivered_by_account_id` for the route only.
- The route sends the run without the account id: `delivered_by_name` (`getCoachDisplayName`, as `runs/route.ts:73-77` does, from `achievements.ts`) and `delivered_by_me`. The picker roles (`LINK_ROLES`, coach / organization_admin / admin, `session-block-links/route.ts:60`) are the same three that already read the coach display name from `GET runs?finished=true` (`runs/route.ts:57`), so no role reads anything new.
- Option text: `plan — day, start time (gym time) · class · You / Run by name`. Start time via `formatGymTimeOfDay` (`src/lib/gymTime`); a run with no start instant (legacy) shows no time, never a made-up one.

### 26C-F6: "Show older" and a date filter
- `listSelectableRuns(org, { before?: runId, onOrBefore?: 'YYYY-MM-DD', limit = 50 })`, keyset paging in the existing order (`delivered_on desc, created_at desc, run_id`): `before` is the last run on the current page, looked up inside the organization (a run id from another gym finds nothing and returns an empty page). The date filter is in the `where`, before the limit. Reads `limit + 1` to answer `has_more`.
- Route: `?runs=options&before=<run_id>&on_or_before=<YYYY-MM-DD>`; a malformed date is a 400. Answer `{ ok, runs, has_more }`.
- Page: a "Show older sessions" button under the picker while `has_more`, appending the next page; a date input "Delivered on or before" that reloads the first page. A failed "show older" read says so and keeps the runs already shown.

## Allowlist (PR a)
- `apps/web/components/FinishedSessions.tsx`, `apps/web/components/finishedSessions.test.tsx`
- `apps/web/app/coach/session-scripts/page.tsx`, `apps/web/app/coach/session-scripts/page.test.tsx` (or a new `pastVersion.test.tsx` beside it)
- `apps/web/src/server/pilot/sessionBlockLinks.ts` (`SelectableRunRow`, `listSelectableRuns` only), `sessionBlockLinks.pg.test.ts`
- `apps/web/app/api/pilot/coach/session-block-links/route.ts` (the `runs=options` branch only), `route.test.ts`
- `apps/web/app/coach/development-blocks/page.tsx`: the link-picker hunks only (`SelectableRun` type `:189`, picker state `:402-403`, the options read `:576-590`, the picker `:2023-2066`)
- this plan file

Checked against every open PR's file list today (#2597-#2638 and the older open drafts): none touches these files. COACHREACH-1 #2609 holds no file here. `sessionScripts.ts` is read only. No shared registration file. MIGRATIONS: NONE.

## Test (pass/fail), named
`cd apps/web && npx jest components/finishedSessions.test.tsx app/coach/session-scripts app/api/pilot/coach/session-block-links/route.test.ts`, with new cases:
1. FinishedSessions with `onOpenVersion`: the "Open version 3" button calls it with the run's script_id and 3; a plain session has no button.
2. Session-scripts page: opening a past version shows "Read only" and no Start, Schedule, Edit or Retire control; opening from the list still shows them.
3. Route: `runs=options` passes `before`/`on_or_before` through, refuses a bad date with 400, answers `has_more`, and sends no `delivered_by_account_id`.
4. Development-blocks page: two runs of one plan on one day have different option text (time, class, coach); "Show older sessions" appears with `has_more`, fetches with `before=<last run_id>`, and appends.
`sessionBlockLinks.pg.test.ts` gains cases for the keyset page, the date filter before the limit, and a foreign-org `before`; it runs in CI's pg job.
Negative control: the same new cases run against origin/main's source files; expected to fail, output recorded in the PR.

## Size
About 250-300 changed lines outside tests.

## Rules kept
No role, gate, route permission, reader projection, consent rule or audit row changes. No new warning. No AI. Settled runs are not written.

## PR b (26C-F2), sketch only; its own plan and GO after PR a merges
- Storage: a new table `pilot.session_run_blocks_done (organization_id, run_id, block_id)` with composite foreign keys to the run and the script block, one migration `pilot_slice_postgres_session_run_blocks_done_migration.sql` with its runner (search_path pinned before the readiness read) and the shared registrations. Written in the finish transaction only (`settleRun`), so a settled run stays immutable after finish. `blocks_completed` is then the count of ticked blocks for a scripted run; a plain run and older runs keep their typed or null count.
- Readers: nothing else reads the new table in PR b except the finished-sessions list and the finish answer (OBSERVED by grep at PR b time).
- Files outside this brief's allowlist that the finish needs: `apps/web/components/SessionScriptLiveDelivery.tsx` (the finish form, `blocksCompleted` input at `:1139`, `:1196`, `:1662`) and `apps/web/app/api/pilot/session-scripts/runs/[runId]/route.ts` (the finish body, `:86`, `:309-343`). See the question below.

## Questions

QUESTION FOR App Overwatch: may RUNS-1 PR b also edit `components/SessionScriptLiveDelivery.tsx` (finish-form hunk) and `app/api/pilot/session-scripts/runs/[runId]/route.ts` (finish-body hunk), which the brief's allowlist does not name but the finish step lives in?
- A: Yes, add both, finish hunks only (Recommended). The block ticks are entered where the coach finishes, and the route is where the finish body is read. No open PR holds either file today.
- B: No; PR b stores ticks from a new route. Adds a route and an inventory line for one field.
Plain: the coach ticks blocks on the finish screen, which is in a file the brief did not list.
Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched "settled run", "blocks_completed", "which blocks", "end notes"), docs/current/CLOUD_LANE_RULES.md, this brief, this PR's comments.
