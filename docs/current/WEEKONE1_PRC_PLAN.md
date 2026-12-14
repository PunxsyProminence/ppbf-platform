# WEEKONE-1 PR c plan: a late Next must not move a class back

Lane WEEKONE-1 (App build lane, 2026-12-14). Asked by OVERWATCH on #2754 (comment 7686897936), stacked on PR b's branch (`claude/pensive-ritchie-3vw7d0-b`, head `471210a4`). Each line below was read on that branch (OBSERVED, file:line). App Overwatch's ruling tonight replaces the limit accepted on #2165 **for step moves only**. Here taps and the other run actions keep it. Nothing is built until a comment starting "OVERWATCH: GO".

## What is wrong (OBSERVED)

- `ADVANCE_SQL` (`src/server/pilot/sessionScriptRuns.ts:656-659`) sets `current_block_id = $3` on any live run, whatever step the run is on. Both senders use it:
  - the plain call `moveSessionScriptRunCursor` (`:780-797`), which reads first (`requireOwnLiveRun`) and then runs the update outside a transaction;
  - the keyed call `keyedSessionScriptRunAction` (`:1012`, the advance at `:1065-1069`).
- The route (`app/api/pilot/session-scripts/runs/[runId]/route.ts:215-232`) takes `to_block_id` only. Any other field is refused (`UNEXPECTED_FIELD`, `:221-224`).
- The class screen sends `{ action: 'advance', to_block_id }` from three places (`components/SessionScriptLiveDelivery.tsx:1670`, `:1679`, `:1884`).
- The save queue sends one save at a time, in order, within one page, but not across two devices (`src/lib/saveQueue.ts:45-52`, "Known limit"). So a Next kept on a tablet with no wifi lands after the same coach moved the class on another device, and moves it back.

## Fix

### Server (`sessionScriptRuns.ts`, one place for both senders)

- `RunActionAsked` (`:960`) advance gains `fromBlockId?: string | null`:
  - `undefined` means the field was not sent (a page opened before the release): exactly today's statement;
  - `null` means "no step yet".
- One statement decides it, never a read first and a write after:
  `update ... set current_block_id = $3 where organization_id = $1 and run_id = $2 and run_state = 'in_progress' and current_block_id is not distinct from $4 and current_block_id is distinct from $3 returning ...`
  This is `ADVANCE_FROM_SQL`. `ADVANCE_SQL` stays for the field-missing case.
- No row back: read the run in the same transaction (the keyed path already holds the row lock; the plain path is moved into `withTransaction` with `lockRunRow`) and say why:
  - not live: `SESSION_RUN_NOT_LIVE` (409), as today;
  - already on the target: answer yes with the run, write nothing (no audit row on the keyed path);
  - anywhere else: new `SESSION_RUN_MOVED_ELSEWHERE` (409), with the step it is on (`current_block_id`) in the answer.
- Keyed path: the key lookup stays first (`:1036-1052`), so a resend of a move that landed still reads as saved after the class has moved on. `recordedAsk` (`:979-990`) leaves `fromBlockId` out, so a move with the same key is never refused as reused.
- A live scripted run always has a step (`pilot_ssrun_cursor_matches_state`, `infra/azure/pilot_slice_postgres_session_run_plain_migration.sql:19-25`), and a plain session is refused before the update. So a null from-step on a scripted run ends as "moved elsewhere". Tested, not built for further.

### Route (`runs/[runId]/route.ts:215-232`)

- `from_block_id` is accepted. Missing is passed as `undefined`, `null` as `null`, and a non-empty string trimmed. Anything else gets `badRequest('from_block_id')`.
- The allowed-fields list adds it. No permission, role or gate line changes.
- The error answer for `SESSION_RUN_MOVED_ELSEWHERE` carries `current_block_id`.

### Class screen (`SessionScriptLiveDelivery.tsx`)

- One sender, a new `src/lib/sessionRunMove.ts` `advanceBody(toBlockId, fromBlockId)`, so the chalkboard lane's PR b and PR c use the same one later. The three buttons call it.
- The from-step is the step on screen at the tap, kept moves included: the block at `askedIndex` (`:513`, `asked.current_block_id`), not `run.current_block_id`. Otherwise the second of three kept Nexts would carry the first one's from-step and be refused.
- Going back on purpose works: Previous and "Go to this block" send the step on screen now.
- `SESSION_RUN_MOVED_ELSEWHERE` joins `RUN_REFUSED_AFTER_KEY` (`:241`), so a refused resend says "already moved", not "not known".
- A refused kept tap leaves the queue and is never sent again. The queue already shifts a refused save and goes on (`saveQueue.ts:643-657`), so kept taps behind it are still tried, each judged by its own from-step. The screen reads the run (`resyncAfterNotLive`'s read, `:1053`) and says "The class has already moved: it is on <step>." in the console's existing alert line.
- End session's ticks: a refused move loses its tick (PR b's rule), and a move answered "already there" keeps it (saved).

### `src/lib/saveQueue.ts:45-52`

The "Known limit" note is corrected: step moves now carry the step they were tapped from and are refused if the class has moved since. Here taps and the other run actions keep the limit.

## Tests, shown failing on main first

Real database (`sessionScriptRuns.pg.test.ts`):
- a stale Next (from-step behind the run) is refused `SESSION_RUN_MOVED_ELSEWHERE` and writes nothing;
- a resend of a keyed move that landed is answered yes, with one write and one audit row, after the class moved on;
- three kept moves in a row, each with its own from-step, all land;
- two devices move at once from the same step, and one wins, the other refused (two connections, both started before either commits);
- a null from-step on a scripted run ends as moved elsewhere;
- already on the target answers yes with no second audit row;
- the field missing behaves as today.

Route (`route.test.ts`): `from_block_id` accepted, null kept as null, wrong type refused, the new error's body.

Screen (`sessionScriptLiveDelivery.test.tsx`):
- each button sends the step on screen;
- three kept Nexts carry blk-2, blk-3, blk-4;
- a refused kept Next is not resent, the run is read, the line names the step;
- a kept Next behind a refused one is still sent;
- the tick goes for a refused move and stays for "already there".

## Files (allowlist) and size

| File | Change | Estimate |
|---|---|---|
| `apps/web/src/server/pilot/sessionScriptRuns.ts` | from-step statement, why-read, plain path in a transaction | ~60 |
| `apps/web/app/api/pilot/session-scripts/runs/[runId]/route.ts` | accept `from_block_id`; error body | ~15 |
| `apps/web/src/lib/sessionRunMove.ts` (new) | the one sender | ~15 |
| `apps/web/components/SessionScriptLiveDelivery.tsx` | buttons use it; refusal words; `RUN_REFUSED_AFTER_KEY` | ~30 |
| `apps/web/src/lib/saveQueue.ts` | comment only | ~6 |
| tests: `sessionScriptRuns.pg.test.ts`, `route.test.ts`, `sessionScriptLiveDelivery.test.tsx` | | (tests) |

About 125 changed lines outside tests. `MIGRATIONS: NONE`. No role, gate or permission line changes. High risk: two reviewers (one on the statement and its races, one on roles, gates, readers, consent and audit rows). Open PR file lists to be checked again before the build push. `sessionScriptRuns.ts` is also changed by WEEKONE-1 PR a (#2752), in other functions.

## Questions

None. Checked, not answered in: `docs/current/OWNER_DECISIONS.md`, the brief, OVERWATCH comments on #2754 (7686897936 sets the conditions).
