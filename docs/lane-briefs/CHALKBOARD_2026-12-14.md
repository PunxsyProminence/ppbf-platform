# CHALKBOARD-1: the live chalkboard (App build lane, 2026-12-14)

Opus, medium effort. One session for the whole job, one PR at a time. This file is on branch `overwatch/lane-briefs` only and is never merged. Read "Every lane" in `WAVE3_2026-12-13.md` and "Every lane, added" in `WAVE5_2026-12-14.md` on this branch first: every line there binds you too.

**Goal.** The coach runs the room from one chalkboard that shows what is really happening: today's class and its steps, the clock, who is here, and what needs the coach.

**The owner's words, 2026-12-14.** He picked the mock-up where the chalkboard is the screen: "Chalkboard screen". Then: "i want them atleast this sty;e, use chat gpt to validat and work on them with you to get them into the app so it is more dynamic". He has not seen the live version yet and looks in the morning. So keep every word, size, colour and picture easy to change: one place each.

**The design, on this branch in `docs/lane-briefs/chalkboard/`:**
- `chalkboard-live.html`: the working design. Open it in a browser and take your own pictures. The TRY IT strip on top is not part of the screen.
- `PACKAGE.md` (updated 03:30Z): what moves and what real thing moves it, what each part shows when its read fails or motion is off, the rules the screen must keep, the three automated tests, and what was not tested. Where this file and the package differ, this file governs.
- `src.html` and `D.json`: the source, easier to read. `pieces/`: 12 pictures, 161 KB, no words in them.
People, reports and times in it are made up. Confirm every code line it cites at origin/main.

## Rulings (App build lane, technical)

1. **One board, one way to run a class.** The coach home draws the board before a class, after it, and when there is none. Start goes to `/coach/class`, which draws the same board running. The live class keeps its one set of rules in `components/SessionScriptLiveDelivery.tsx` (Start, Next, Pause, End, kept taps, takeover, the end-of-class record). The board is a new face on them, never a second copy of their calls. If you find a better seam, show it in the plan for PR c.
2. **The parts only draw.** No part fetches, saves or runs a timer of its own. Values and presses come in as props.
3. **Nothing moves unless something real happened.** A tag flips when the server has saved it, not on the tap.
4. **Who sees what does not change.** The board is for coaches, where the coach home and class screen already are. Every read keeps its own permission check. A restriction shows the name and "No sparring"; a training hold shows the name and "Training hold, your call" (the owner's word for it on every screen, OD-2026-10-17-001 ruling 1; the design still says "Contact hold", which is wrong). Every scope reads the same on the board; the scope shows when the athlete is opened. No reason, no date and no report text on the board while a class runs. Nothing here goes to the gym TV, an athlete or a family.
5. **Floors that stay:** 55px targets, 19.2px text, never colour alone, text contrast as the design tests measure it, visible keyboard focus, and no movement when the device asks for reduced motion. Every dial says its number in text, so a screen reader gets it without the needle. The step tray on a phone may be 45 wide and 55 tall.
6. **Function over the old look.** A design rule or a test that pins today's look may change when the board needs it. Say which one, what it protected, and what protects it now.

7. **The parts are for the whole app, not only this board.** The look goes to every page later, area by area (OD-2026-10-08-011, ruling 3), and the gym TV may use them. So contact level, coach notes, holds and anything about health are optional in every part. Without them the part still looks finished and leaves no gap.
8. **A day with nothing to show** has a gym saying or boxing quote on the board, with the status line under it (OD-2026-10-03-010, OD-2026-10-03-015). Take it the way `components/Chalkboard.tsx` does: the quotes library, and the gym's own sayings when that is empty or not read. The design does not show this.
9. **The failed-read and reduced-motion table in `PACKAGE.md` is the standard. No button is switched off because a read failed:** a coach with bad wifi must still be able to run and end the class. Each button does what it does today, and says what is true of it (checked at main `9c28f4c1`):
   - **Next, Back, Pause, Resume and End are kept** and sent when the wifi is back (`keepSave` in `SessionScriptLiveDelivery.tsx`, `src/lib/saveQueue.ts`). Only these say "kept, not saved yet".
   - **Start is not kept.** It is one send (`src/client/startClassSession.ts`). With no answer the screen reads the coach's live session and, if it finds none, says the start may not have gone through. Keep those words; never say "kept" on Start.
   - **A late Next is refused, once its fix is in main.** Today the server sets whatever step it is sent while the class is live (`ADVANCE_SQL`), so a Next kept on one device can move the class back. App Overwatch ruled on 2026-12-14 that it must not. WEEKONE-1 builds it as its own small PR after #2754: each move carries the step the coach was on, the server refuses it if the class has moved, and the screen says so and names the step the class is on. The board uses that same sender and those same words; it adds no second fix. Here taps and the other actions keep the limit written in `src/lib/saveQueue.ts`. Until that PR is in main, do not write that the server refuses a late Next.
10. **Rounds come only from the round timer the coach sets.** Plan steps hold no rounds, so the design's "Round 1 of 2" is wrong for the app. With no round timer, show the plan time left. In the part, the round line is a value it may or may not be given.
11. **A step with no set minutes** says "You set the time" on coach screens and never counts down. LIVEMIN-1 (#2747, #2751) is making that true in the data and on the class screen. Use its `minutes_set`; never add a second fix.

## PR a: the parts (start now, no plan needed)

New files only, so it collides with nobody.
- Parts: board (frame, slate, header), step line, chalk tray, stopwatch, brass button, dial, bag, alert row, connection strip, safety tag, name tag, pinned notice. Suggested home: `apps/web/components/class-board/`. The name "chalkboard" is already taken by the members' chalkboard.
- Styles in one stylesheet of their own, scoped to the board, in `design-system/`, joined the way the others are. Keep the manifest in step (`npm run design:manifest`).
- Pictures copied to `apps/web/public/class-board/`, with a short README: what each is, and that they were cut from a generated picture made for this app.
- A specimen page beside the other ones in `design-system/components/`, showing every part in every state with sample names. It is not a page of the app.
- Every state in the design: before, running, rest, last ten seconds, over plan, sparring ("You set the time", no countdown), no class, after, no wifi, a failed read ("Not read", grey dial, no needle), 8 flagged people with all 8 reachable, 16 names.
- A plain step's clock says "Plan time left" or "Over plan". "Step time" and "Time is up" wait for PR e.
- Tests: each state's words; a failed read never shows a number or a clear; the floors in ruling 5; reduced motion.
- About 400 lines outside tests and the stylesheet. If it is more, split it into two PRs, not one large one.

**Pictures of your work.** Take them at 1180x820, 820x1180, 1024x768 and 390x844, look at them beside the design, and say what differs. Put them on a branch of your own that is never merged, and link it in the PR. A green test does not show that it looks right.

## PR b: the board on the coach home (plan first)

Starts from a main that holds PR a and both BOARDCLASS-1 PRs (today's class, then its steps, in today's look). Files: `components/CoachFloorFocus.tsx`, `components/CoachWorkspace.tsx`.
- The board takes the place of the floor panel at the top. Its before, after and no-class views, with the reads the page already makes.
- List every control and every line the floor panel has today, and where each one is on the new board. Nothing is lost.
- It must look like one screen with the running board (PR c): same frame, same places, same header on both pages. Start and End change what is written on the board, not the room around it. End lands on this board's "after" view.
- Opened while a class runs, it shows the running step and one button back to the class. It never shows Start for a class already under way. It keeps its own 2-minute reads and shows the time of the last one, so nobody takes them for live.
- The needles: Here, Seats, Readings. Name the read behind each one. Where the page has no such read yet, leave the dial out and say so.

## PR c: the class runs on the board, with the live reads (plan first)

Starts from a main that holds PR b, LIVEMIN-1 PR b, WEEKONE-1 PR b and WEEKONE-1 PR c (the late Next), which edit the class screen. The reads for holds, restrictions and reports come in with it: the board must not run a class on two-minute reads. In the plan, count what they make the server do for one gym evening.

**High risk** (App Overwatch): it shows restrictions and holds live. Opus, and two reviewers.

It puts them on the before view of the coach home as well as on the running board, in place of the line PR b shows there ("Holds and restrictions are not on this board yet."). Holds and restrictions are two reads: when one fails, the board names that one.

**The read, decided by App Overwatch on 2026-12-14.** One combined read every 10 seconds while a class runs and the screen is visible, and every 2 minutes otherwise. Also at once after a tap, on return to the screen, and on entering a contact step.
- One route, with a few queries one after another and none per athlete. The database pool is 10 connections (`src/server/pilot/db.ts:111`).
- Never two reads at once from one screen, and a time limit on each.
- It stops while the screen is hidden, and slows down after repeated failures.
- It shows the age of the last good read. A failed read never shows as clear. An older answer never replaces a newer one.
- It writes nothing, and no audit row per read. At main `9c28f4c1` the reads it joins (`training-holds`, `coach/medical-restrictions`, `coach/pain-reports`, `escalations`) write none. Check that again; if one does by then, stop and ask.
- The same role checks and the same athletes as the lists it replaces. It carries names and kinds only. Pain-report notes are not in its answer (OD-2026-11-23-006), not just left off the screen.
- A new route, so it goes on the API list that the tests check.

**Readings on the phone.** The readiness words are in the list the Readings dial opens, not on the name tags (asked of the owner for the morning). The design hides the dials on a phone while a class runs, so give that list another way in there, such as a line in what opens from the clock bar.

**Done when (PR c).**
- What needs the coach is on the running board: new alerts, family reports and escalations included, the red bag's count, "Check before contact", and the yellow strip. A coach who stays on this page for an hour misses nothing that the coach home would have shown. Opening an alert does not clear it; Handled does.
- The coach home, opened during the class, shows the running step and the way back, and offers no Start for it.
- A second device shows the same step.
- Nothing the class screen can do today is lost, with or without a connection.

## Later, each with its own plan

- PR d: the gym reacts. Tags flip, alerts drop in, kept taps show, needles move, each from its real source.
- PR e: the moment a step starts is saved, then a true step clock. App Overwatch allows one migration: one added column that may be empty, nothing rewritten. You never run it.
- PR f: the same parts on the check-in and safety screens.

## Done when

A coach on a gym tablet can see today's class, start it, run every step, see who is here and what needs them, and end it, from one board, and nothing on that board claims something that was not read or saved.
