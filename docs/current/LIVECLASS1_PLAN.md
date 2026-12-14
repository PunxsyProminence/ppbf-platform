# LIVECLASS-1 plan: the class screen while a class is running

Lane LIVECLASS-1 (wave 6, App build lane, 2026-12-14). Plan only. Nothing is built before "OVERWATCH: GO" on this PR.
Read at origin/main `794bd80bb7fe6e2d45a5d1d522abb211aa3cb127`. Paths are under `apps/web`.
Labels: OBSERVED (read in code at that sha, file:line), INFERRED, UNVERIFIED.

## 1. The five faults, checked at origin/main

| # | Fault | At origin/main | Kept in this PR |
|---|---|---|---|
| 1 | The clock falls behind while the tablet sleeps | OBSERVED. `components/SessionScriptLiveDelivery.tsx:440` adds 1 each time a 1-second interval fires (`setDisplaySeconds((seconds) => seconds + 1)`). The server's value is applied only in `applyServerRun` (`:397-402`). Nothing listens for the page being shown again: a search of the file for `visibilitychange` and `pageshow` finds nothing. | Yes |
| 2 | After a reload or on a second tablet, the list of logs in this class is empty | OBSERVED. `loggedInterventions` starts as `[]` (`:732`) and is only added to by this tablet's own logs (`:821`, `:942`). The GET (`app/api/pilot/coach/intervention-executions/route.ts:90-106`) takes only `athlete_id`; `listExecutions` (`src/server/pilot/interventionExecutions.ts:309-324`) has no run filter. The records carry `session_run_id` (`interventionExecutions.ts:98`). | Yes |
| 3 | After End session is kept, the finish fields can still be typed in, and the typing is never sent | OBSERVED. `finishInHand` exists (`:612`). The finish body is built once, when End session is pressed (`finishBody`, `:1623-1659`), so later typing is not sent. The "Athletes present" input (`:2155`), the reset tick (`:2177`), the three note boxes (`:2186`, `:2194`, `:2202`) and the contact level selects (`components/SessionContactLevels.tsx:115`) have no lock. The finish buttons already use `disabled={controlsLocked}` (`:2238-2260`); this PR does not change those. | Yes |
| 4 | The start screen's class list is read once | OBSERVED. `components/SessionClassPicker.tsx:60-76` reads on mount only ("Read once per mount"). After that only the clock default is worked out again every 30 seconds (`:78-82`), on the same list. A class marked `held_by_other_session` stays marked until a remount. The class page remounts the picker only after a superseded refusal (`app/coach/class/page.tsx:375`, `:506`). | Yes |
| 5 | The head count can differ from the named list | OBSERVED. `components/SessionRunPresence.tsx:651-660` (`countForFinish`) counts the read marks plus every tap still waiting. A refused tap is taken out of `askedTaps` (`:479`), so the box is corrected while the form is open. The disagreement that lasts is when End session was pressed while a tap was still waiting and that tap is then refused: the finish has already sent the count with it. | No. See section 3. |

## 2. The fix for each fault

### Fault 1: the clock (`SessionScriptLiveDelivery.tsx`)
- Keep the server's reading as `{ seconds, at }`, where `at` is `Date.now()` when the answer was applied (in `applyServerRun` and at first render). Do not use `performance.now()`.
- Shown seconds while running: `seconds + max(0, floor((Date.now() - at) / 1000))`. Paused: `seconds`, frozen. The 1-second interval only makes the screen draw again; it never adds.
- The same sum runs when the page is shown again (`visibilitychange` to visible, and `pageshow`), so the clock is right on the first draw after waking.
- The clock never goes below the server's seconds: if the device's clock was set back, the difference counts as 0 (the `max(0, …)` above). A newer server answer always replaces the base, as today.
- When the page is shown again, the console also reads the run again with the read it already has (`readLiveRun`, `:1039`). By the rule it already uses (`serverAnswers`, `:396`, used at `:1100-1103`), a read that started before a later answer is dropped. If the read finds this run, it is applied (`applyServerRun`). If it finds another run or none, it goes through the path the screen already uses for that (`showOtherLiveRun`, `:1056`). See question 2.
- A failed read: nothing comes off the screen. The clock goes on from the last server reading plus the device's clock. No new words.
- Load on the server: one GET of the live run each time the page is shown again. No timer.

### Fault 2: the list of logs in this class
- Route GET (`route.ts`): takes `session_run_id` as well. It must look like a run id (letters, digits, `_` and `-`, at most 100), otherwise 400. (As built: run ids are `ssrun_<ms>_<8 hex>`, `sessionScriptRuns.ts:474`, not UUIDs; the plan said UUID, which was wrong.) Roles stay `EXECUTION_ROLES`. The athlete gate stays as today: with `athlete_id`, `assertActorCanAccessAthlete`; without it, rows are kept only for athletes in `accessibleAthleteIds`. So a coach never gets a log about an athlete they do not reach, also with a run id.
- `listExecutions` (only): an optional run id adds `and e.session_run_id = $n`. It stays scoped by `organization_id` and drops superseded rows. Sort is `created_at desc`, then `execution_id`.
- Console: reads `?session_run_id=<run>` when it opens, when the run changes (takeover in place), and when the page is shown again. Reads are numbered: an answer for a read that is not the newest, or for a run no longer on screen, is dropped.
- Merge: the list shown is the server's rows for this run, plus this tablet's own logs that the server did not return yet. A row is matched by `execution_id`, and also by `lineage_id` (a corrected log has a new `execution_id` and keeps the first one's id as `lineage_id`, `interventionExecutions.ts:105`, `:522`). So a log made here shows once, including a kept log that lands later.
- A failed read (4xx, 5xx, dropped, timed out, or a 2xx without `items`): the rows already on screen stay. One line says: "The list of interventions logged in this class could not be read. Something may already be logged." Logging stays open. The list has no count or badge of its own (`:2041-2051`); the "not saved yet" line (`:2035-2038`) is about this tablet's kept logs and stays true.
- What the server does: one organization-scoped select on `pilot.intervention_executions` filtered by run, plus the existing reach check on the athletes returned, each time the console opens, takes over a run, or is shown again.

### Fault 3: the finish fields are locked while a finish is in hand
- While `finishInHand`: "Athletes present", "Blocks completed", the three note boxes get `readOnly`. The reset tick, the blocks-done ticks and the contact level selects get `aria-disabled="true"`, and their change handlers do nothing. Nothing gets `disabled`, so focus is not lost.
- `SessionContactLevels` gets one prop, `locked`. It does only that; the levels are sent exactly as now.
- Words: the existing line at `:2231-2233` gets a second sentence: "The form is locked: it sends what it held when you pressed End session." Each locked field points to that line with `aria-describedby`.
- Nothing kept changes. If the finish is refused, or another run is taken over in place, `finishInHand` turns false and the fields open again with the same text (nothing clears them now; a test proves it).
- "Blocks completed" and the blocks-done ticks are not on the brief's list, but they are finish fields too and the same fault applies. See question 1.

### Fault 4: the class list on the start screen (`SessionClassPicker.tsx`)
- Read today's classes again when the page is shown again, and with a "Read today's classes again" button beside the list (`btn btn--ghost`, an existing class). While a read runs the button is `aria-disabled`, with a ref guard.
- While it runs: the list on screen stays, with a line "Reading today's classes...".
- If it fails: the list stays, and one line says "Today's classes could not be read again. This list may be out of date." The "You have no class on the schedule today" line and each "(another live session is running it)" mark come from that list, so they are under that line. On a failed re-read the choice is not changed (unlike the first read, which chooses open gym).
- If it works, and the coach has not picked: the default is worked out from the new list, as the 30-second timer already does (`onChange(..., { picked: false })`).
- If it works, and the coach picked a class that is still free: the choice stays (`onChange(value, { picked: true, classes })`). If that class is now held by another session, or is no longer on the list: the choice is cleared to "Choose the class, or No class, to start." and one line says "<title> is now run by another live session. Choose again." (or "is no longer on today's list"). A class another coach finished is free again and can be picked.
- The same picker is used by Session Plans (`app/coach/session-scripts/page.tsx:597`) and by tying a live session (`components/SessionRunClass.tsx:314`). They get the same re-read. Their handlers already take `picked: true` and `picked: false` reports. No parent file changes.
- What the server does: one GET `runs?classes=today` each time the page is shown again or the button is pressed (same 8-second limit as today).

## 3. Fault 5: left out
The smallest honest fix is not a few lines. The count is fixed into the finish body when End session is pressed (`finishBody`, `:1634-1646`). A tap refused after that cannot change what was sent. Making the two agree needs the server to count the marks when the finish lands, or the finish to say "count from the marks". Either changes the finish route and `sessionScriptRuns.ts`, which are not on this lane's list. `SessionRunPresence.tsx` is also held by open PR #2776. Left out, as the brief allows.
INFERRED: a later lane could send `athletes_present_from_marks: true` and let the server count, when the box was filled from marks and not typed.

## 4. Files, size, tests
Files (only these):
- `components/SessionScriptLiveDelivery.tsx`
- `components/SessionContactLevels.tsx`
- `components/SessionClassPicker.tsx`
- `app/api/pilot/coach/intervention-executions/route.ts` (GET only)
- `src/server/pilot/interventionExecutions.ts` (`listExecutions` only)
- tests: `components/sessionScriptLiveDelivery.test.tsx`, `components/SessionContactLevels.test.tsx`, `components/sessionRunClass.test.tsx`, `app/api/pilot/coach/intervention-executions/route.test.ts`, `src/server/pilot/interventionExecutions.pg.test.ts`
- this plan file

Size, INFERRED: about 180-220 lines outside tests (clock 35, log list 70, route and read 20, lock 30, picker 45).
No migration. No role, gate or permission line changes. No new outgoing message.

Open PRs checked for these files at 2026-12-14 (every open PR's file list, through the API): only `SessionRunPresence.tsx` is held (#2776), and this PR does not touch it.

Pass/fail test: `npx vitest run components/sessionScriptLiveDelivery.test.tsx components/sessionRunClass.test.tsx components/SessionContactLevels.test.tsx app/api/pilot/coach/intervention-executions/route.test.ts`, plus the pg suite for `listExecutions` in CI. New cases:
1. The clock after a 10-minute sleep with no timer firing (the device clock moves 600 s, one tick) shows +600.
2. Asleep while paused: still the server's seconds.
3. A re-read on waking that lands after a newer answer is dropped.
4. A reload shows this run's logs and no other run's (pg: two runs, one filter).
5. A kept log shows once after it lands, also when the server returns it first.
6. The finish fields are locked while kept, and open again after a refusal with the words still there.
7. A class freed by another coach can be picked after a re-read; a picked class now held is cleared and named.
8. Route: `session_run_id` keeps only reachable athletes; a bad id is a 400.
Negative control: the same cases run against origin/main's source must fail. I will record the result.
Two fresh-context reviewers: one for kept saves, takeovers and late answers; one for the contact levels and who can read the log.

## 5. Questions (recommended option first)
1. QUESTION FOR App Overwatch: Lock "Blocks completed" and the blocks-done ticks too?
   A (recommended): yes, they are finish fields and have the same fault. B: only the fields the brief names.
2. QUESTION FOR App Overwatch: On waking, when the re-read finds another run or none?
   A (recommended): use the screen's existing path (`showOtherLiveRun`: show that run with its words, or hand back with RUN_GONE). B: take the seconds only when it is this run, and do nothing else.
3. QUESTION FOR App Overwatch: The new words (the lock line, the log-list failure, the picker lines) are PROPOSED. Accept, or name others.

Checked, not answered in: the LIVECLASS-1 section and house rules of `WAVE6_2026-12-14.md`; "Every lane" in `WAVE3_2026-12-13.md`; "Every lane, added" in `WAVE5_2026-12-14.md`; `docs/current/CLOUD_LANE_RULES.md`; a search of `docs/current/OWNER_DECISIONS.md` for the clock, the wake and the class picker.

## 6. As built, after OVERWATCH GO (comment 7699157398 on #2783)
- Answers taken: 1 A (and "Tick every block" was already locked by `controlsLocked`, unchanged); 2 as ruled (this run: take it; another or none with nothing to lose: `showOtherLiveRun`; something to lose: the console stays and the clock stops (words as in section 7); a finish in hand or settled here: nothing); 3 with the changed sentence "The fields above are locked until this is answered."
- Change 1: all three reads on return use `components/useRereadOnReturn.ts`. The run read skips the hook's read on mount, in the read itself.
- Change 2: the clock is drawn again at the start of the run read on return, before any fetch.
- Changes 3-5: the picker treats a choice on screen that it did not report as its own default as chosen (a `?class=` link), reports it as picked, and clears it when the class is held or gone. A first read that failed and a later one that lands: the line goes and the default comes from the list, unless the coach chose No class (a tap on No class while it already shows chosen now counts as the coach's choice). While Start or a tie is being sent (`holding`), no read again starts and one that lands changes nothing.
- Change 5 needed the three places that use the picker to pass `holding`, one line each: `app/coach/class/page.tsx` (`starting`), `app/coach/session-scripts/page.tsx` (`startBusyScriptId !== null`), `components/SessionRunClass.tsx` (`busy`). No other line in them changes.
- Change 6: rows of this run logged by anyone show with the same words as this tablet's own.

## 7. After OVERWATCH comment 7700062790 on #2783
- While "no longer live" shows: typed words get "This session is no longer live on the server, so what you typed cannot be saved here. Copy what you need, then close this screen."; only kept taps waiting get "This session is no longer live on the server. Taps kept on this tablet are still being sent." The line replaces the RUNNING or PAUSED badge.
- Everything under the header sits in one group, `aria-disabled` and described by the line, whose click and change are stopped in the capture phase, so no child control (marks, round timer, class tie, drills, logs, End session, Next) sends anything; text stays selectable. `mutateRun` and `logIntervention` also return at once.
- "Close this screen" reads the live run again: this run, it is taken back; another, it is shown; none, the console closes (`RUN_GONE`). A read that fails leaves the screen and says "The server could not be reached, so this screen stays. Try again in a moment."
- `showOtherLiveRun` does not close the console while the line shows over typed words, unless Close was pressed: so a kept tap answered meanwhile (every caller goes through `resyncAfterNotLive` into it) leaves the words. `applyServerRun` clears the line.
- Picker: the reading line, the first-read failure and the failed read again share one `aria-live="polite"` paragraph under the list, always rendered (empty when there is nothing to say). Not `role="status"`: the pages around the picker find their one status. At 796e752f, 12 tests in `app/coach/session-scripts/page.test.tsx` already failed this way: that file answers the classes read with a 2xx that has no list, which the picker now says could not be loaded, and that line was a second status. With the live region they pass again, unchanged. "Choose again" stays above the list.
- Size: 435 lines added outside tests and docs, 75 of them comments; past the 420 named, so said on the PR before READY.
- After both reviewers read 4e855cc0: Close's read has the same 10-second deadline as the wake read; a kept tap refused while the line shows over typed words does not take over another live run either (only Close does); taps already waiting when the console opens are said as waiting; Close's failed-read alert starts over each time the line comes or goes. Tests added for a hanging Close read, a refusal with another run live, and a log read that is a 2xx without the list or whose body hangs.
