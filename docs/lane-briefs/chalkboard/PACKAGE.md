# The live chalkboard: package for the app

Written 2026-12-14 (UTC) by the third-party review lane for the App build lane.
Code read at main `fb412676`; paths are under `apps/web/`.

**Where this file and `CHALKBOARD_2026-12-14.md` differ, that brief wins.** The blank-minutes fix named under "Watch for" is built by another lane (LIVEMIN-1), not here. The pictures folder is not on this branch: open `chalkboard-live.html` instead.

## What the owner asked
- 2026-12-14: "Chalkboard screen" (the pick, mock-up 2).
- 2026-12-14: "i want them atleast this sty;e, use chat gpt to validat and work on them with you to get them into the app so it is more dynamic".

My reading of the second one (INFERRED, not confirmed): the chalkboard look is the minimum for the app's screens, coach floor first; the screens move with what is really happening in the gym; ChatGPT checks it; it goes into the app.

The owner has not yet seen this live version. The words above cover building it; the build lane decides lanes and timing. The owner looks at this version in the morning, so keep builds 2 and 3 easy to adjust until then.

## Files here
- `chalkboard-live.html`: the working design. Open it in a browser. The TRY IT strip on top is not part of the screen.
- `pictures\` 1 tablet, 2 tablet (last 10 seconds, time up, after, no class), 3 phone, 4 tablet upright, 5 no wifi and failed reads, 6 the eraser.
- `pieces\`: 12 cut-out pictures (wood, slate, frame, brass, tags, notices, bags), 161 KB together. No words or numbers are in any picture.
- `source\`: the page's source, the build script and the workout data.

People, reports and times are made up. The workout is real (week 1 Monday). Oswald and Caveat are already the app's fonts (`app/globals.css:143, 145`).

## What moves, and what real thing moves it

| On the screen | Moves when | Where it comes from |
|---|---|---|
| Board shows the whole plan, then one big step | Coach taps Start | `GET session-scripts/runs?classes=today`, `GET session-scripts?script_id=`, `POST session-scripts/runs` |
| Eraser wipes, next step is written | The step changed (here or on a second screen) | `advance` with `to_block_id`, `current_block_id` |
| Stopwatch, blue ring in rest, red ring in the last 10 seconds | The round timer | `session-scripts/runs/[runId]/timer`, `RoundTimerControls.tsx` |
| "On time / 2 min behind", "Over plan +0:35" | Class time against the plan | Same sum the gym TV uses, `seconds_to_scheduled_end` (`src/server/pilot/gymTvs.ts:738`) |
| Name tag flips to Here | The check-in is SAVED, never on the tap alone | `session-scripts/runs/[runId]/athletes`, the register |
| Needles | The real counts: here, seats, readings | The reads the board has today. No reading: no needle, grey dial, "Not read" |
| New alert row, then the red bag keeps counting it | A new report. Opening it does not clear it; Handled does | `usePainReports`, escalations, family reports |
| "Check before contact" box | The step has contact and someone is restricted or on a hold | `coach/medical-restrictions`, `training-holds` |
| Yellow strip | No wifi, or a read failed | `src/lib/saveQueue.ts` for the kept taps |
| Pinned notices | Staff post one | Announcements, placement `gym_notices` |

Reduced motion set on the device: every change is immediate.

## Rules the screen must keep
1. A USA Boxing restriction reads "No sparring: name". A training hold reads "Contact hold, your call: name". Holds warn and never block (OD-2026-11-29-001, OD-2026-10-06-024). The restriction is the hard stop (OD-2026-11-10-002).
2. A failed read of holds keeps the last known names with the time, says it could not be read, and offers Try again. It never shows as clear.
3. A kept tap says "kept, not saved yet". "Saved" appears only after the server answers.
4. No pain-report notes on the board while a class runs (OD-2026-11-23-006). Name and kind only, as `app/coach/class/page.tsx:64` does today with `withNotes: false`.
5. A sparring step never counts down and never says who is cleared. "You set the time."
6. After class, only steps that were reached are marked, and they are called reached, not done.
7. Touch targets 55px and text 19.2px or larger. The phone's step tray is the one exception today: 45 wide, 55 tall.

8. On a day with nothing to show, the board shows a saying or boxing quote from the app's quotes library, with the status line ("No class today") under it (OD-2026-10-03-010). The picture of the empty day does not show the quote.

## Build order
Each ships alone. Aim for about 400 lines outside tests.

| # | Build | Done when |
|---|---|---|
| 1 | Today's class and its steps on the board, in today's look (already planned) | The board shows the class, its steps, and a plain sentence for no class, no plan, a withdrawn plan and a failed read |
| 2 | The look as shared parts: board, stopwatch, brass button, dial, tag, alert row, strip, notice, name tag. First used on the coach board | The coach board matches picture 1 (left) on tablet, upright and phone, with live text, and every old control is still reachable |
| 3 | Run the class from the board, WITH the live reads | Start, Next, Pause, End and the rounds work from the board through the class screen's own actions; a second device shows the same step; holds and alerts arrive without a reload |
| 4 | The gym reacts: tags flip, alerts drop in, kept taps shown, needles move | Each row in the table above is driven by its real source, and nothing moves on a timer of its own |
| 5 | Save when a step starts (one small migration), then a true step clock | The step clock survives a reload and matches on a second device |
| 6 | The same parts on the class screen, check-in and safety list, then every other page, area by area (OD-2026-10-08-011, ruling 3) | Each screen uses the shared parts, no second copy |

Build 3 carries the live reads because of ChatGPT's one change to my order: do not ship a board that runs a class on two-minute safety reads. I agree.

Plain-step clock before build 5: label it "Plan time left" or "Over plan", never "step time". The pictures still say "Step time", "Step 6:24" and "Time is up"; those words are right only after build 5.

## How often it reads (settled by App Overwatch, 2026-12-14)
One combined read every 10 seconds while a class runs and the screen is visible; the 2 minutes of today otherwise (`COACH_TILES_REFRESH_MS`); and at once after a tap, on return to the screen, and on entering a contact step. The gym TV reads every 5 seconds when live, the round clock every 10. `useRereadOnReturn` already does the timer and the return. An older answer must never replace a newer saved one.

## Automated tests to add
1. **Safety and failed reads.** A restriction stays a stop, a hold stays a warning, a failed or old read never shows as clear, and with 8 people flagged all 8 can be reached.
2. **One class, two screens, bad wifi.** A repeated Next cannot skip a step, another coach cannot move the class, a kept tap cannot overwrite something newer, and kept, refused and saved look different.
3. **Time and numbers.** Plan time and true step time stay separate, pause and overtime survive a reload, a failed read never shows a number, and reached is not called done.

## What ChatGPT checked
Three rounds, pictures and a description only. Its last word: "GO for implementation with these requirements incorporated into acceptance criteria." It did not read the repo or run the page.

Declined, with the reason:
- Blocking contact for a training hold: the owner ruled that holds warn.
- Removing the needles: the owner picked the look, and each one shows a real share.

Still to handle in the build: when wifi returns, check each kept tap is still valid before sending it, and say which ones were refused.

## Tested on the design
Five screen sizes by sixteen moments, every control pressed, no page errors. Nothing hidden behind anything else. Two lists scroll inside their own box: names when 16 athletes are on the list, and the plan on a 1024x768 tablet when the yellow strip is showing.

## Not tested
A real gym tablet, gloves, reading it from across the room, real data, the real app.

## Watch for
- `#2735` merged tonight and changed `SessionScriptLiveDelivery.tsx` and `SessionRunPresence.tsx`. `#2736` was still open at 2026-12-14T03:16Z.
- A sparring step with blank minutes becomes 5 minutes when a plan is made (`DEFAULT_STEP_MINUTES`, `src/server/pilot/sessionScriptAuthoring.ts:75, 207`). Fix it in build 1, or rule 5 fails.
