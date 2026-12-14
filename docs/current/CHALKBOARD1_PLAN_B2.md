# CHALKBOARD-1 plan, PR b2: the board after class and with no class

This is lane CHALKBOARD-1 (App build lane, 2026-12-14). It holds the plan only: nothing is built before "OVERWATCH: GO".

**Where it stands**
- It stacks on PR b (#2765, head `6f150680b701f23e151b4b471f2e8291757e1e97`), as Overwatch asked at 09:10Z: "Start the next part now, the board after class and with no class, as its own plan-first PR, from a new branch stacked on this one."
- Every line below was read at that head. Paths are under `apps/web` unless they say otherwise.
- Labels: OBSERVED means read in code or in the brief at that head, with file:line. INFERRED means reasoned from what was read.

**What it answers**
- The brief: "The coach home draws the board before a class, after it, and when there is none" (ruling 1), and "Its before, after and no-class views" (PR b).
- Ruling 8: "A day with nothing to show has a gym saying or boxing quote on the board, with the status line under it."
- `PACKAGE.md` rules 6 and 8.
- Overwatch's GO, point 6 (04:40Z): "After class: leave out a number the page never reads. 'Not read' is only for a read that failed."
- Overwatch at 08:59Z and 09:10Z: "after the last class the Seats dial says 'No class' beside a clock that says 'No more classes today'", and "Put the Seats dial's 'No class' after the last class in that plan."

## 1. What the board shows today, after class and with no class (OBSERVED)

**After the coach's last class has ended, with no session live:**
- `shownClass` is null. `CoachWorkspace.tsx:2004-2010` picks the first line of the coach's own that is not cancelled, and `buildClassBoard` drops every ended class from `lines` (`src/lib/coachBoardClasses.ts:129-132`).
- **Title:** "The Floor" (`CoachFloorFocus.tsx:228, 533-535`). **Sub:** none (`:537`).
- **Slate:** empty. `stepsBoard` is null when there is no class, so `.cb-home__plan` draws nothing.
- **Clock:** the `none` face, with the list's sentence: "No more classes today" or "You have no more classes today" (`:527-530`).
- **Seats dial:** `{ state: 'none' }`, drawn as "No class" (`:447-452`; `class-board/words.ts:42`). This is the doubling Overwatch named.
- **The rest:** the Readings dial, the rack, the safety line and the plate ("Start or pick a session") are as before a class.

**On a day with no class:** the same board, with the clock saying "No class today" (gym has none) or the list's own sentence ("No class is scheduled for you today", "No class for you today").

## 2. What the page reads, and what it does not (OBSERVED)

1. **The schedule read holds every class on every day.** `listSchedulerStore` has no date filter (`src/server/pilot/schedulerDb.ts:105-124`), and the page keeps the whole reply as `scheduleClasses`. So the coach's last ended class today, and the coach's next class today or on a later day, are known **with no new read**.
2. **No read on this page says how the class went.** `GET /api/pilot/session-scripts/runs` answers only the coach's live run (`app/api/pilot/session-scripts/runs/route.ts:122-124`).
   - With `?finished=true` it lists the gym's last 50 settled runs (`src/server/pilot/sessionScriptRuns.ts:1243-1267`). For each it also looks up a coach's name per distinct coach (`route.ts:76-78`) and the present athletes. Its answer has no `class_id` (`route.ts:81-108`).
   - The coach home does not make this read. Only `FinishedSessions.tsx:108` and the class screen after End (`SessionScriptLiveDelivery.tsx:1106`) do.
3. **"Steps reached" has no read.** End clears `current_block_id` (`sessionScriptRuns.ts:751`). `blocks_completed` and `athletes_present` are counts the coach types at End, kept as typed and possibly empty (`sessionScriptRuns.ts:767-768`; `SessionScriptLiveDelivery.tsx:171-175, 1625-1626`). They are what the coach said, not what was read.
4. **The register is a day's, not a class's.** `GET /api/pilot/coach/attendance-today` reads the athlete-day record. The rack's "N here" is already that count.
5. **The quotes library is one read any signed-in account may make.** `GET /api/pilot/quotes?live=1` runs one query and checks no role (`app/api/pilot/quotes/route.ts:93-103`). `components/Chalkboard.tsx:143-147, 192-200, 255-256` reads it once. On a failed read it falls back to `GYM_SAYINGS` through `sayingSource` and `pickSaying` (`components/gymSayings.ts`, re-exported from `gym-tv-timer`). A library quote is always shown with who said it (`Chalkboard.tsx:273-274`).

## 3. The design's after and no-class views, and what each item stands on

From `chalkboard/src.html:271, 290-291, 297, 311-312` and `PACKAGE.md:62, 64`.

| Design item | What it rests on | In this PR |
|---|---|---|
| Title "Week 1 Monday is done", sub "Class is over" | Nothing read says a session ran. The schedule says only that its time has passed | The title of the coach's last class today, from the schedule. Sub: its time. The line: **"Its time is over."** Never "done": that would claim a class ran |
| "Next class: Open gym, 6:45 PM. No plan picked yet." | The schedule read (2.1) | **Yes.** The coach's next own class that is not cancelled, today or later: "Next class: <title>, <time>" (a later day: "<weekday> <time>"), then its workout line ("Workout: X" / "No workout picked"). Left out when the schedule holds none |
| "N of M were here" | The register is the day's (2.4). The rack already says "N here" | Left out (GO point 6) |
| "N of 7 steps reached" | No read (2.3) | Left out |
| "47 min, planned 45"; clock "Class ran 47:00" | Only `?finished=true` (2.2), which the page does not make | Left out. Question 2 |
| "N still need you", "Open what needs you" | The bag comes with PR c | Left out |
| "See the steps" | The steps are read only for a class not yet ended (`CoachWorkspace.tsx:2006-2007`) | Left out |
| Plate "Write the note" / "Start open gym" | The press opens Session Plans (GO point 4) | The plate keeps "Start or pick a session" |
| No class: "No class today" + next class + "Look at Wednesday's plan" | The schedule | The saying (below), the status line under it, then the next class line. No plan link: the class screen opens only today's classes. Question 3 |
| Seats/Here dials "No class" | Overwatch 08:59Z and 09:10Z | **Seats is left out** when no class is shown and the schedule and account were read (`state: 'none'`). The clock already says it, and a screen reader hears the clock. While an open-gym session runs, Seats keeps "No class" as it does today (not this PR's views) |
| The rack "Nobody is due today. Anyone who walks in shows up here." | The rack lists the roster and each tag's register word, which is true | The rack is unchanged |
| A saying on a day with nothing to show (ruling 8; `PACKAGE.md:64`) | The quotes read (2.5) | **Yes**, on both views. Question 1 |

## 4. The changes

1. **`src/lib/coachBoardClasses.ts`** (rules only, no markup). Two helpers from the same classes:
   - `lastEndedToday(classes, accountId, nowMs)`: the coach's own class today, not cancelled, with the latest end that has passed.
   - `nextClass(classes, accountId, nowMs)`: the coach's own class with the earliest start after now, not cancelled, any day.
   - Each returns a line (title, time, workout). `nextClass` adds `day` (the gym weekday, empty for today).
   - With no account id known, both return null: nothing is guessed (as `buildClassBoard`).
   - Words: `BOARD_WORDS.timeOver` "Its time is over." and `nextClass(...)` "Next class: …".
2. **`components/CoachWorkspace.tsx`.**
   - Passes `endedClass` and `nextClass` from `scheduleClasses`.
   - Makes the quotes read once on opening, the way `Chalkboard.tsx` does, and passes `saying` (the line, and who said it when it is a library quote). On a failed read the gym's own sayings stand in.
   - The read waits until the board needs it (`face` is `none`), so a coach with a class to run makes no extra call. INFERRED cost: one query per coach-home opening on a day with no more classes.
3. **`components/CoachFloorFocus.tsx`.**
   - **After view** (no live session, the schedule and account read, the coach has no class left today, `endedClass` set):
     - title `endedClass.title`, sub its time;
     - on the slate: "Its time is over.", its workout line, the saying, the status line (the clock's sentence), and the next class line.
   - **No-class view** (no live session, the schedule and account read, no class of the coach's today): title "The Floor" (unchanged). On the slate: the saying, the status line, and the next class line.
   - **Seats** is not drawn in either view. Readings stays.
   - A failed or loading schedule or account read shows neither view. The strip and "Not read" stay as in PR b; a failed read is never "no class".
4. **Specimen and manifest.** Rebuilt only if `class-board.html` changes (it should not: no part changes).

## 5. Allowlist

- `apps/web/src/lib/coachBoardClasses.ts`
- `apps/web/components/CoachWorkspace.tsx`
- `apps/web/components/CoachFloorFocus.tsx`
- `design-system/components/class-board.html` and `design-system/manifest.json`: none expected; only if a regeneration changes them
- Tests: a new `apps/web/src/lib/coachBoardClasses.test.ts` (none exists yet; `buildClassBoard` is tested through `coachFloorClasses` and `coachFloorBoard`), `apps/web/components/coachFloorBoard.test.tsx`, `apps/web/components/coachFloorClasses.test.tsx`, and a new `apps/web/components/coachFloorAfter.test.tsx`
- This plan: `docs/current/CHALKBOARD1_PLAN_B2.md`

No server file, no route, no migration.

## 6. Named test: `components/coachFloorAfter.test.tsx`

1. After the last class: the class's title and time, "Its time is over.", its workout line, the saying, "No more classes today" under it, the next class line. **No Seats dial and no "No class" beside the clock.**
2. Another coach's class still to come: "You have no more classes today".
3. No class at all: "No class today" under the saying. No class for this coach: "No class for you today".
4. The next class on a later day names the weekday. With none in the schedule, there is no next class line.
5. A cancelled class is never the ended or the next class.
6. A failed schedule read, or a failed account read: neither view. The strip names it, Seats says "Not read", and no saying is shown.
7. A library quote shows who said it. After a failed quotes read, a gym saying shows.
8. No number appears that the page never read: no "were here", no "steps reached", no minutes run.
9. While a session is live, neither view (the running board, as PR b).

`coachBoardClasses.test.ts` (new):
- `lastEndedToday` and `nextClass`, with the account id unknown, other coaches' classes, cancelled classes, a class at midnight, and a later day.

## 7. Size

About 150-200 lines outside tests: helpers about 50, workspace about 40, board about 80. Tests about 250.

## 8. Questions for App Overwatch

1. **The saying after the last class.** Ruling 8 says "a day with nothing to show". After the last class the slate has the class and the next class on it. I would still show the saying there, above the status line, as the design's empty slate has room for it. Yes, or only on a day with no class?
2. **How the class went** (minutes run, steps, who was here). Only `?finished=true` holds it, and it is gym-wide (50 runs, a name lookup per coach) and carries no class id. I would leave it out here and let PR c, where End lands on this board's after view, carry End's own answer to it. Yes?
3. **The next class on a later day.** The schedule read already holds it. I would name it ("Next class: Week 1 Wednesday, Wednesday 5:30 PM. Workout: Week 1 Wednesday") with no link, since the class screen opens today's classes. Yes?
