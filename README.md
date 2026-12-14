# CHALKBOARD-1 PR a1: pictures (never merged)

`a1/` is the specimen page `design-system/components/class-board.html` at
commit e25a4b7 on `claude/clever-goldberg-9frctk`, photographed in Chromium
(Playwright) at 1180x820, 820x1180, 1024x768 and 390x844: one picture per room
section (`notread` is the round timer not loaded) (`<state>-<size>.png`), the parts sheet: every clock face, the trays and the buttons (`parts-*`), and the
running board with reduced motion on (`run-reduced-motion-*`).

`design/` is `docs/lane-briefs/chalkboard/chalkboard-live.html` (branch
`overwatch/lane-briefs`) at the same sizes (`?s=<state>&clean`), for the
side-by-side. The design's `up` is "Time is up", which the board says as
"Over plan" until PR e.

People and times are made up. This branch holds pictures only and is never merged.

## a2

`a2/` is the same specimen page at commit 3accfc2 on
`claude/clever-goldberg-9frctk-a2`, at the same four sizes. It shows every a2 room:
- `before`: Ivy kept for wifi, Lou refused and back on its saved side;
- `many`: sixteen names;
- `before-fail`: nothing could be read;
- `alert`, `wifi`, `fail`, `after`, `none` and `unread`;
- `run`, and `over`: the 1024 watch that Overwatch asked about;
- the parts sheet.

`over-1024-before-after.png` puts the a1 watch (left) beside the a2 watch (right), "Next when ready" against the red ring.

## a2, Overwatch's round (7c1e406)

`a2r2/` is the specimen at commit 7c1e406, at the four sizes:
- `fail`, `many` and the new `fail-many` (the reads failed, with eight names last known);
- `alert`, where "Open" is centred;
- `before`, with the 90-letter notice cut after four lines.

## b

`b/` is PR b's board on the coach home (`CoachFloorFocus`) at commit 5f0800e on
`claude/clever-goldberg-9frctk-b`. The component is bundled alone with the design system's
stylesheet and photographed at the same four sizes. The "Today's classes" box below the room
therefore lacks the dashboard's own styles. Views:
- `before`: the class shown, its steps, "Starts in";
- `live`: a session running, the step it is on, "Last read";
- `fail`: the register, readiness, the session and its here marks could not be read again (last known);
- `never`: the register and readiness never read;
- `none`: no class today (the slate stays empty until after class and no class come in their own PR);
- `list`: the readings list open from "Today's readings".

### b, Overwatch's round at 5f0800e (now 189d8de)

`b/` is replaced with the same views at 189d8de. Every view now passes a real `onRetryReads`, so the
strip's Try again shows. Added at 1180x820 and 390x844:
- `after`: the coach's last class has ended ("No more classes today" on the clock);
- `withdrawn`: a running board whose workout was taken out of use and whose step's drill was withdrawn;
- `reread`: a failed re-read of the running session, with the strip's one Try again;
- `oldsched`: a failed schedule re-read: the strip names today's classes, "Not here yet" is last known.

### b, Overwatch's round at a0f67e5 (now 44e0e85)

Added at 1180x820:
- `stepsfail`: the board before a class whose steps could not be loaded. The class still names its
  workout ("Workout: Week 1 Monday") above "The steps could not be loaded." and its Try again.

## b2: after class and no class (#2772), at a8acb6e

`b2/` is PR b2's board on the coach home at commit a8acb6e on `claude/clever-goldberg-9frctk`, bundled
the same way as `b/`, at 1180x820 and 390x844. The times in them are the harness's own clock, so
they can read as early morning. Views:
- `b2after`: the coach's last class today has ended. Title and time with its workout, "Its time is
  over.", the next class (on a later day, with its day). The clock says "No more classes today", and
  there is no Seats dial.
- `b2none`: no class for this coach today. A gym saying with "No class today" under it, then the
  next class. No Seats dial.

## b4: "Next" stays in view (CHALKBOARD-1 PR b4), at 73a23f5

`b4/` is the coach home while a class runs, at commit 73a23f5 on `claude/clever-goldberg-9frctk-b4`. It was drawn the same way as `b3/`: `app/globals.css` compiled, the app's fonts and the coach home's wrappers, at 2x. Sizes are 1180x820, 820x1180 and 1024x768. The steps come from the seed files of #2748 at 6f8e9a13, built into blocks by the app's own `blocksFromTemplateSteps`. Names on the rack are made up; the times are the harness's clock.
- `longest-step`: the class step with the most words, "SIT Warm-Up: Easy Minutes, Progressive Builds, Two Maximal Efforts" and its coach's note. It is step 1 of 5 in "Phase 1 — Foundation / Novice — Conditioning session, 45 minutes (HIIT)".
  - `before-` and `after-`: the stage at the top, with the floor read good and failed.
  - `after-scrolled-to-end-`: the note scrolled to its end, with its last line above "Next".
- `longest-next-name`: the step before the longest next name in the seed (106 characters). It is step 5 of 7 in "8-Week Non-Contact Boxing Pilot Program — Week 3 Tuesday", where "Next" is cut with "..." and the minutes stay.
