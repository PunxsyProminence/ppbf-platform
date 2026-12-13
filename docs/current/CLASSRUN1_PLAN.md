# CLASSRUN-1 plan: the class console after a takeover in place, and plan progress (R2 A-F1, A-F2, B-F2, B-F4, B-F10)

Read at origin/main `721ae84`. Plan only: no source changes until "OVERWATCH: GO". Lane brief: wave 3 of 2026-12-13, section CLASSRUN-1 (App Overwatch's technical ruling on A-F2, not Jason's). Paths below are under `apps/web`.

## Findings, each re-checked at origin/main (OBSERVED unless marked)

**A-F1: CONFIRMED.** The console takes another live run over in place through `applyServerRun` (`components/SessionScriptLiveDelivery.tsx:374-378`), called from `showOtherLiveRun` (line 989) when a save finds a different live run. The page keys the console on the run it mounted (`app/coach/class/page.tsx:441-443`, `key={liveRun.run_id}`), so a takeover in place does not remount it. Inside the console the plan stays the first run's:
- `isPlain` is `initialRun.script_id === null` (line 364);
- `loadDetail` reads `initialRun.script_id` and runs once (lines 430-450), so `detail` and `blocks` (line 452) stay the first run's plan;
- block names, previous/next and the current block (lines 452-462) are worked out against those blocks. Only the finish ticks already check `detail.script_id === run.script_id` (line 1266).
The page itself already reads the latest run (`shownRun = reportedRun ?? liveRun`, page.tsx:85, used at 480 and 484), so no page change is expected (see allowlist).

**A-F2: CONFIRMED.** The finish form's typed values are plain state, not kept per run: `blocksCompleted` (line 1251), `athletesPresent` seeded from `initialRun.athletes_present` (1276-1279), `athletesPresentTyped`, `resetProtocolUsed` (1300), and the three notes (1301-1303). After a takeover in place they stay and would be sent with the adopted run's End session. The ticks (1259-1263), the older notes (1309-1310), the level choices (1386-1391) and the marks (1394-1399) are already kept per run. The #2705 "older notes" place is at lines 1972-1986 (`data-testid="older-finish-notes"`, "Clear older notes"); text there is not sent with a finish.

**B-F2: CONFIRMED.** `app/coach/class-plans/StartOnPlan.tsx`: the athlete picker stays enabled while a start is in flight (line 187 disables it only for the roster). Changing athlete clears the tick, weeks and error (lines 178-185), but the start's answer then sets `tickNeeded` (135), `needingWeeks` (136-138), the error (139) and the result (142-143) with no check of which athlete is chosen now, so athlete A's "needs load confirmation" answer paints under athlete B, and B's Start would send `load_tick` on A's answer.

**B-F4, what remains: CONFIRMED.** `app/coach/class-plans/PlanProgress.tsx:122` shows " · Issued from here" only from the screen's own `issued` map (state at 150, filled at 327 after an issue, emptied at 240 on athlete change). The read already returns the stored link per session (`src/server/pilot/athletePlanProgress.ts:68` and `:276`, `issue_id: mark?.issue_id ?? null`), and a re-mark keeps it (`src/server/pilot/athleteTrackProgress.ts:163`, `coalesce(excluded.issue_id, ...)`). After a reload the stored link is never shown. No server change is needed. A session issued here and not yet marked done has no stored link (nothing records it in plan progress); after a reload that one still cannot show the words. That is outside this finding and is not built.

**B-F10: CONFIRMED.** `components/CoachMissToMake.tsx:143-166`: interventions and holds are read in an effect keyed on `[athleteId, hasPairs]` only, and the read state is not set back to loading. The page remounts the panel per athlete (`app/coach/attempt-log/page.tsx:832`, `key={athleteId}`). When the attempts change for the same athlete (a new attempt recorded, older ones loaded) the comparisons change but the old read is used, so a new pair can say "None recorded" from a read made before it existed.

Nothing found already fixed or already ruled. No open PR touches any file below (checked against all 8 open PRs at the time of this plan).

## Fix per finding

### PR a (A-F1, A-F2)

- **A-F1.** The plan read follows the run on screen: `isPlain` and `loadDetail` use `run.script_id`; when the run's `script_id` changes, `detail` goes back to loading and the adopted run's plan is read (a late answer for the earlier plan is dropped). Until the adopted plan loads, blocks show as loading, the same as at first open; a failed read is the existing "unavailable" state with its retry. The finish ticks keep their own `detail.script_id === run.script_id` check.
- **A-F2 (ruling in the brief).** When the run id changes in place:
  - The numbers start fresh for the adopted run: blocks completed empties; athletes present takes the adopted run's own stated count (`athletes_present`) or empties and is filled from the marks again; reset used goes back to unticked.
  - Typed notes are not thrown away and not sent: any non-empty note moves out of the fields into the existing older-notes place (#2705) for the adopted run, with its own words that say where it came from. Proposed words (Overwatch's to change): "Notes you typed for the earlier session on this screen. They are not sent with this session: copy into the form what you want to keep, or clear them." The coach keeps (copies) or clears them with the existing "Clear older notes" button. The fields start empty.
  - The kept-notes store (`src/lib/finishNotesKept.ts`) is not changed: the earlier run's own refused notes stay keyed to the earlier run, as now.
- Nothing else changes: no new route, request, warning or message; the page's settle and run-gone paths are untouched.

### PR b (B-F2, B-F4, B-F10)

- **B-F2.** Each start remembers the athlete it was sent for; its answer (tick needed, weeks needed, error, result) is kept with that athlete and is shown only while that athlete is chosen. Switching back to that athlete shows it again. The Start button never sends a tick that was asked for another athlete. A lost reply keeps the existing "Nothing was confirmed; check the Development blocks page" words, under the athlete it was for.
- **B-F4.** The row shows " · Issued from here" when the screen issued it this visit or the read's stored `issue_id` is set: `issued={issued[id] ?? session.issue_id ?? undefined}`. Words unchanged.
- **B-F10.** The interventions and holds are read again whenever the comparisons change (keyed on the pairs' attempt ids), set back to "Reading…" first, and an answer for an earlier set of comparisons is dropped. A failed read keeps "Interventions could not be read" / "Holds could not be read".

## File allowlist (exact)

PR a, source:
- `apps/web/components/SessionScriptLiveDelivery.tsx`
- `apps/web/app/coach/class/page.tsx` (expected unchanged; listed because the brief names it, touched only if a test shows the page needs it, and said in the PR)

PR a, tests:
- `apps/web/components/sessionScriptLiveDelivery.test.tsx` (add cases)

PR b, source:
- `apps/web/app/coach/class-plans/StartOnPlan.tsx`
- `apps/web/app/coach/class-plans/PlanProgress.tsx`
- `apps/web/components/CoachMissToMake.tsx`

PR b, tests:
- `apps/web/app/coach/class-plans/StartOnPlan.test.tsx`, `apps/web/app/coach/class-plans/PlanProgress.test.tsx`, `apps/web/components/CoachMissToMake.test.tsx` (add cases)

`src/server/pilot/athleteTrackProgress.ts` is cited by the brief but needs no change. No migration, no route, no shared add-a-line file.

## Tests (pass/fail, named)

- PR a: `cd apps/web && npx jest components/sessionScriptLiveDelivery.test.tsx app/coach/class/page.test.tsx`. New cases: after a takeover in place to a run on another plan, the adopted plan is read and its blocks named (the first plan's are not); blocks completed, athletes present and reset used start fresh; typed notes are gone from the fields, shown in the older-notes place with the earlier-session words, and the adopted run's End session body carries none of them unless the coach copies them back; "Clear older notes" clears them.
- PR b: `cd apps/web && npx jest app/coach/class-plans/StartOnPlan.test.tsx app/coach/class-plans/PlanProgress.test.tsx components/CoachMissToMake.test.tsx`. New cases: A's held start answering TRACK_NEEDS_LOAD_TICK after the coach picked B shows no tick under B and B's start sends no tick; back on A it shows; a stored `issue_id` reads "Issued from here" after a fresh load; a new pair for the same athlete triggers a new read, shows "Reading…" then the new answer, and a failed re-read says it could not be read.
- Negative control for each PR: the same new cases run against origin/main's source and must fail; recorded in the PR.

## Size

- PR a: about 60 to 100 changed lines outside tests.
- PR b: about 40 to 60 changed lines outside tests.

## Checked against rulings

`docs/current/OWNER_DECISIONS.md` searched for takeover/adopt, Miss-to-make, "Issued from here" and load confirmation: no ruling covers or blocks these. #2705's GO (older notes shown below the fields, not overwritten, not sent) is followed. No role, gate, reader, consent rule or audit row changes. No migration. No CONFLICT.
