# WEEKONE-1 PR b plan: three things on the coach's screens

Lane WEEKONE-1 (App build lane, 2026-12-14), brief `docs/lane-briefs/WAVE5_2026-12-14.md` on `overwatch/lane-briefs`. Each fault below was confirmed at origin/main `fb412676` by reading the code (OBSERVED, file:line). Nothing is built until a comment starting "OVERWATCH: GO".

## 1. The contact label

**What is wrong (OBSERVED).** `contactStructure()` (`src/server/pilot/sessionScriptAuthoring.ts:152-158`) labels a plan `contact` when any step carries contact and the contact steps are not all at the end, so Week 1 Monday (one light technical block of seven) is stored as `contact`. The plan list shows the stored value raw (`app/coach/session-scripts/page.tsx:677`, `script.contact_structure.replace(/_/g, ' ')`), and Finished sessions shows "Planned contact: contact" (`components/FinishedSessions.tsx:185`).

**Fix (words only).** The stored `contact_structure`, `contactStructure()`, caps, gates, clearance checks, `contactStructureAfter` and what athletes and families read do not change. `sessionScriptAuthoring.ts` (LIVEMIN-1's) is not touched.

- Server, read only. `listSessionScripts` (`sessionScripts.ts:143`) adds one field, on its own line: `block_contact_levels`, the plan's blocks' `contact_level` in running order (`array(select b.contact_level from pilot.session_script_blocks b where b.organization_id = s.organization_id and b.script_id = s.script_id order by b.block_order)`). `listSettledRunsForOrganization` (`sessionScriptRuns.ts:1170-1185`) adds the same for the run's own script version (null for a plain session).
- One pure function, new file `src/lib/sessionContactWords.ts`: `plannedContactWords(storedLabel, blockLevels)`.
  - At least one block has a level other than `none`: "<highest level> in <n> of <m> blocks", using `humanizeContactLevel` (`src/lib/drillPresentation.ts:9-21`), e.g. "Light technical contact in 1 of 7 blocks", "Controlled sparring in 2 of 7 blocks". `n` counts every block whose level is not `none`.
  - No block carries a level (no blocks, all `none`, or the list is missing: an imported plan) and the stored label says contact (`contact` or `split_non_contact_then_contact`): today's words (`replace(/_/g, ' ')`), so the page never says less contact than the record does.
  - Stored `non_contact` and every block `none`: today's words.
  - A block level outside the ladder (the column is free text, `pilot_slice_postgres_session_scripts_migration.sql:89`, no check): today's words, because it cannot be ranked without guessing.
- Order of levels: `none < light_technical < conditioned < controlled_sparring < open_sparring`, from `CONTACT_STAGES` ("The contact ladder, lowest to highest", `src/server/pilot/athleteContactCaps.ts:44-45`, from `VOCABULARIES.contact_level`). The same order is in `athleteDrillExposure.ts:95` and the checks in `pilot_slice_postgres_drill_library_v3_migration.sql:247` and `pilot_slice_postgres_session_run_contact_level_migration.sql:109`. The client file takes the order from the shared vocabulary that `CONTACT_STAGES` reads, not a new list (to be confirmed client-safe before building; if it is not, a question goes here, not a copy).
- Used at `page.tsx:677` and `FinishedSessions.tsx:185`.

**Reads added.** No new request: one sub-select per plan in the list read and per run in the Finished sessions read. Nothing is taken off the screen while it runs or if it fails (the list read is the same request as today).

**Tests, shown failing on main first.** `sessionContactWords.test.ts` (each rule above, including "never less than the record"); `page.test.tsx`: a plan with levels `[none x6, light_technical]` stored `contact` reads "Light technical contact in 1 of 7 blocks", and an imported plan with no levels still reads "contact"; `finishedSessions.test.tsx`: "Planned contact: Light technical contact in 1 of 7 blocks"; `sessionScripts` pg read returns `block_contact_levels` in running order.

## 2. The TV list while a code is open

**What is wrong (OBSERVED).** After a code is made, `GymTvPanel.tsx` reads the list once (`mintCode`, `:210-245`) and never again until the coach presses Refresh (`:320-333`), so a TV that has paired still shows as waiting with "Last seen: never" (`:185` of the rows) and no Send button (`usable = tv.status === 'paired'`). A failed read clears the rows (`setTvs([])` at `:177` and `:183`).

**Fix.** In `GymTvPanel.tsx` only.
- While a code is on screen (`minted !== null`) and the panel is open, read the list every 5 seconds. Stop when the minted TV's row shows `paired`, when `minted.expires_at` has passed, when the coach presses "Done, hide the code", or on unmount (the panel has no close control; it closes when it unmounts). No read while `document.visibilityState === 'hidden'`; a read is made when the page shows again if the code is still open.
- Quiet: no "Refreshing...", and the Refresh button keeps its label.
- Each read is numbered; an answer is applied only if no later read has been applied. Each per-TV action that replaces a row bumps an action counter; a read that started before the last action answered does not replace rows (its answer is dropped and the next tick reads again).
- A failed quiet read keeps the rows and adds one line under the list: "Could not re-read the TV list. These rows may be out of date." The line goes on the next good read. The manual Refresh is unchanged.
- When the minted TV shows `paired`: the code is taken off the screen and the panel says "[TV name] is paired." (polite live region) until the next code or a hide.

**What the stale-list line covers (every line that uses the list, per "Every lane, added").** Each row's status badge and "Last seen" (`:171-245`), the Send / Take off buttons (`usable`), "No TV is paired right now." (`:162`, kept only when the last read succeeded: after a failed quiet read with an empty list it shows the failed line instead), and the orphaned-error check (`:310`). The one line sits under the list and names the list as a whole.

**Reads added.** Takes nothing off the screen while it runs or when it fails. Server: one `GET /api/pilot/gym-tvs` every 5 s per open code: the sign-in check, `requireRole` (`app/api/pilot/gym-tvs/route.ts:21-23`), then `listGymTvs` (`gymTvs.ts:197`), which runs `sweepIdleRuns` (an update that settles runs idle three hours) and one select. A code lives five minutes (`gymTvs.ts:48`), so at most about 60 reads per code. No route, permission or query change.

**Tests, shown failing on main first** (`components/GymTvPanel.test.tsx`, fake timers): after a code is made and 5 s pass, a re-read returning the TV paired takes the code off and says "Ring wall TV is paired.", and the Send button shows; no read while hidden; reads stop after expiry, after "Done, hide the code" and after unmount; a failed quiet read keeps the rows and shows the line; an older answer arriving after a newer one is ignored; a read in flight when an action answers does not replace that row; no "Refreshing..." during quiet reads.

## 3. End session claims every block

**What is wrong (OBSERVED).** The ticks start as "every block done" (`SessionScriptLiveDelivery.tsx:1279-1300`: `unticked` starts empty) and a completed finish sends them (`:1494`), so a session ended on block 2 of 7 records all seven unless the coach unticks five. The words are "Untick any block that was not done." (`:1970`).

**Fix.** In `SessionScriptLiveDelivery.tsx` only, kept tight (LIVEMIN-1 works in this file after).
- The ticks start as the blocks up to and including `run.current_block_id`, in plan order, and the rest not ticked. State becomes `{ runId, ticked: ids | null, touched }`: `null` means "follow the session", so if the session moves on while the form is open the starting ticks follow it until the coach changes one; after a change they stay as the coach left them.
- Words: "Ticked: the blocks this session reached. Change any that are wrong." and the count line kept ("2 of 7 ticked.").
- One button, "Tick every block" (`btn btn--ghost`, an existing class), which ticks all and counts as a change.
- `run.current_block_id` not among the blocks on screen: `tickBlocks` is false and the typed box shows, as for a plan that cannot be read.
- Abandoned: unchanged, sends ticks only when the coach changed one (`:1494`, `:2102`, Overwatch on #2661). Completed: sends the ticks shown, which now start as the blocks reached.
- This replaces Overwatch's choice on #2661 (every block starts ticked), not a ruling of Jason's (search of `docs/current/OWNER_DECISIONS.md` for "blocks done", "#2661", "tick": no entry).

**Reads added.** None.

**Tests, shown failing on main first** (`components/sessionScriptLiveDelivery.test.tsx`): on block 2 of 7, End session shows blocks 1-2 ticked and 3-7 not, with the new words; a completed finish sends `blocks_done` of those two; "Tick every block" ticks all seven and they are sent; a cursor moving to block 3 with the form open ticks block 3 too, until a tick is changed; a current block not in the plan shows the typed box; an abandoned finish with no change sends no ticks.

## Look only (a PR b comment, no code)

Issuing a workout (5.4 s on staging) and opening a template (2.5 s): the database round trips that run one after another, with file and line, and which could run together or be dropped. Posted as a separate comment.

## Files (allowlist) and size

| File | Change | Estimate |
|---|---|---|
| `apps/web/src/lib/sessionContactWords.ts` (new) | the words | ~45 |
| `apps/web/src/server/pilot/sessionScripts.ts` (shared with LIVEMIN-1: own lines) | one field in the list read | ~6 |
| `apps/web/src/server/pilot/sessionScriptRuns.ts` | one field in the finished read | ~5 |
| `apps/web/app/coach/session-scripts/page.tsx` | use the words at :677 | ~3 |
| `apps/web/components/FinishedSessions.tsx` | use the words at :185 | ~3 |
| `apps/web/components/GymTvPanel.tsx` | quiet re-read while a code is open | ~90 |
| `apps/web/components/SessionScriptLiveDelivery.tsx` | ticks from the blocks reached | ~40 |
| tests: `sessionContactWords.test.ts`, `page.test.tsx`, `finishedSessions.test.tsx`, `GymTvPanel.test.tsx`, `sessionScriptLiveDelivery.test.tsx`, the sessionScripts pg suite | | (tests) |

About 190 changed lines outside tests. `MIGRATIONS: NONE`. No role, gate or permission line changes. Open PR file lists to be checked again before the build push.

## Questions

None. Checked, not answered in, and not needed: `docs/current/OWNER_DECISIONS.md` (contact label, gym TVs, blocks done), the brief, this PR's comments.
