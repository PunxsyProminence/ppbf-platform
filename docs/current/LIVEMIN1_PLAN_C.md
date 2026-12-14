# LIVEMIN-1 PR c plan: a half-typed end that can be seen, and a set step's end that carries the steps not set

Lane LIVEMIN-1 (App build lane, 2026-12-14). Plan only. Nothing is built before "OVERWATCH: GO" on this PR.
Asked for by Overwatch on #2774 (2026-12-14 09:47Z). Read at `e1fa58d26851b9716a8da4dfd81d0ac3c9192d10`, the head of #2774, whose tree is the tree at `4a21a7d`. Paths are under `apps/web`; lines are in `app/coach/session-scripts/SessionScriptEditor.tsx` at that sha unless named.
Labels: OBSERVED (read in code or run through the editor at that sha), INFERRED, UNVERIFIED.

## 0. OVERWATCH: GO (#2779, 09:56Z), and what it changed

What was built is this plan with these changes. Where they differ from sections 2-5, this section stands.
- **No `lastEnd` (replaces it in 2b).** A set step's end that cannot be read is kept as typed in `half`. The plan's `end` stays the last end that could be read, so every end in the plan can be read. Move, Remove and Add then run on from it.
- **A set step's start box.** Its start is still written at every key and moves nothing. Leaving the box, or any action that finishes it, reads a kept `half` again against the new start.
- **`aria-invalid`** goes on every end box that shows `half`, set steps too. The "Not finished" line is for steps not set only.
- **`startOpen` and `typeOpenStart` removed.** Every end can be read, so a new block always has a start. Question 1 fell away with them.
- **Answers.**
  - Question 2: the attribute and a bold line, no new style, and one picture at 390 wide.
  - Question 3: yes, the step just left is not excused. Sentence 3 is for typing; after a move, a remove or an add, sentence 5 is the rule.
- **Named exceptions to "a plan with every step set behaves exactly as today":**
  - a move or a remove while an end cannot be read runs on from the last end that could be;
  - a block added then gets that minute;
  - Enter in a set step's end box finishes the box and does not save; a second Enter saves (Overwatch, 10:27Z).
- **After the reviewer (Overwatch, 10:27Z).** For an end that can be read, `owned` is set when its minute changes (`String(end) !== block.end`), so "015" on a step showing 15 is not typed by hand.
- **Outside this plan, at Overwatch's request (10:48Z).** `app/coach/workout-templates/MakeSessionScript.tsx` and its test: "A block with no minutes is given 5." becomes "A block with no minutes has no set time."

## 1. The faults, confirmed through the editor at `e1fa58d`

Both were run as jest tests rendering the shipped editor, then removed. Neither is in a commit.

1. **A half-typed end looks finished.** Step 1 is 0-5, set; step 2 is 5-10, not set. Type `3` as step 2's end, leave the box, and tap "Move up, block 2".
   - OBSERVED: the moved step shows `0` and `3`, its end box has no `aria-invalid`, and the line under it still reads "… Type the minute it ends to set its time." (`:672-680`, shown while `typed` is false).
   - Save sends nothing and says "Block 1: finish typing the minute it ends, or clear it, before you save." (`:477`).
   - The rule holds. Nothing on the step shows it.
2. **An overlap the coach cannot type away.** Warm-up 0-10 set, Sparring 10-20 not set. Type `20` as the warm-up's end, leave, then type `30` for sparring and leave.
   - OBSERVED: the screen shows 0-20 and 10-30, and sparring's start box is read-only. Save sends `blk-warm-up 0-20` and `blk-sparring 10-30, set_minutes: true`.
   - Cause, OBSERVED:
     - the end of a set step is written into the plan at every key and marks it `owned` (`:348-351`), and nothing re-times;
     - only the end box of a step not set is held open and finished by `finishEnd`, which re-times (`:255-261`, `:337-342`).

## 2. How I will fix it (same file and its tests only)

### 2a. One open box for both kinds of end
- The end box of a set step is held open exactly as a step not set's is now. While typing, only `open` changes. Blur, Enter (not during composition), Save, Move, Remove, Add, a copy, or typing in another box finish it first (`settled`, `:316`).
- No second mechanism: `change` (`:333`) stops writing a set step's end at every key, and `finishEnd` (`:255`) takes both kinds.
- A set step's **start** stays as it is now: written at every key, marking the step `owned`, and moving nothing below it.

### 2b. Leaving a set step's end box (`finishEnd`, set branch)
- **A whole number after its start**:
  - it becomes the end and the step becomes `owned` (typed by hand), as now;
  - then the steps below are re-timed by `retime` in its third form, Overwatch's table row 3: a step not set moves; a set step moves only when a step not set above it, and below the step typed, moved in the same pass; an `owned` step stays.
- **Anything else** (empty, not a whole number, not after its start):
  - the box shows what was typed (it is the step's `end`, as now) and nothing moves;
  - Save refuses it in today's words, "Block N needs whole minutes, with its end after its start." (`:498`);
  - a set step gets no "Not finished" line; that line is for a step not set (2d).
- **The last end that could be read.** Each draft keeps `lastEnd`: the end it opened with, replaced whenever an end is finished that is a whole number after its start.
  - `retime` is given a `before` plan in which the step typed has `lastEnd` as its end.
  - So Warm-up 5-10, Sparring 10-20 not set: clear the warm-up's end and leave (nothing moves, the box is empty, Save refuses); then type 20 and leave: sparring moves from 10 (the last readable end) to 20, giving 20-30.

### 2c. `retime` (`:218`)
- It gets one more argument, which steps may move:
  - `'all'`, the existing call from the end of a step not set, unchanged: every later step not `owned`;
  - `'notSet'`: steps not set, and a set step below a step not set that moved in this pass.
- How "moves" is decided and the distances it keeps do not change.
- A plan with every step set has nothing to move in `'notSet'`. INFERRED: such a plan therefore behaves as today in what the screen shows after leaving the box and in what Save sends. The only difference is that the end is read on leaving, not at every key. A random test checks this (3c).

### 2d. A half-typed end that can be seen (a step not set with `half`)
- The end box gets `aria-invalid="true"`.
- In the line under the step (`:672-680`), "Type the minute it ends to set its time." is replaced by `Not finished: type a whole minute after S, or clear the box.`, where S is the step's own start as shown. The first sentence ("You set the time" or "No set time") stays. A copy with no start yet reads `Not finished: type its start, then a whole minute after it, or clear the box.` (my proposal; Overwatch to confirm or reword).
- The box's `aria-describedby` points at that line while `half` is there.
- **Look.** Checked, not answered in: `app/globals.css` (no rule for `aria-invalid`), `app/change-pin/page.tsx:195`, `app/admin/people/page.tsx:2068`, `components/AthleteWorkspace.tsx:3660`. Each of those sets `aria-invalid` and puts the words beside the box: bold, or an alert. The app has no invalid style for an input. I will set the attribute and make the line bold. I will not add a new style unless you name one.
- **Height.** The two forms of the line sit in one grid cell (both in `[grid-area:1/1]`), with the one not in use `invisible` and `aria-hidden`. The line is as tall as the longer of the two, whichever shows. So leaving the box, which happens on mousedown, does not move the buttons below at any width, 390 included.
  - The hint stays in its place, unseen, once the end is typed, as now (reviewer K on #2751).
  - UNVERIFIED in a browser: jsdom has no layout. The test checks that both texts are in the cell and only one is shown. If you want it seen, I will take a 390-wide Playwright screenshot of the editor rendered with the app's CSS.

## 3. Tests (each must fail at `e1fa58d` first, where a fault is named)

### 3a. The cases by name, each through what Save sends
1. Overwatch's case 1, as in section 1:
   - the end box is `aria-invalid`, and the line reads "Not finished: type a whole minute after 0, or clear the box.";
   - Save refuses, naming block 1;
   - clearing the box takes the mark off, and the hint comes back.
2. Warm-up 0-10, Sparring 10-20 not set:
   - `20` for the warm-up: sparring shows 20-30;
   - then `30` for sparring: Save sends `blk-warm-up 0-20` and `blk-sparring 20-30, set_minutes: true`.
3. The same with Bags 20-25 set below: `20` gives sparring 20-30 and Bags 30-35, and `30` for sparring keeps them (Overwatch's table, row 3).
4. A smaller end: warm-up 10 to 5 gives sparring 5-15 and Bags 15-20, sent.
5. Unreadable on the way: Warm-up 5-10, Sparring 10-20 not set:
   - clear the warm-up's end and leave: nothing moves, and Save refuses in today's words;
   - then `20`: sparring 20-30, sent.
6. Not after its start on the way: warm-up 5-10 typed `3` and left: nothing moves, Save refuses; then `20`: sparring moves from 10.
7. A set step's start moves nothing below it: the warm-up's start typed 2, and sparring stays 10-20.
8. A set step typed by hand stays: Bags' end typed first, then the warm-up's end 20. Sparring moves; Bags does not, and the overlap beside Bags is the one allowed.
9. Read once: while `2` of `20` is in the warm-up's box, sparring has not moved. Enter, Save, a Move, and typing in another box each finish it (one test each, as on #2751).
10. A plan with every step set: the warm-up's end 20, and Bags 10-15 stays. Save sends `blk-warm-up 0-20` only, as today.

### 3b. Negative control
Cases 1-6, 8 and 9 fail at `e1fa58d`:
- 1 on the missing `aria-invalid` and the line;
- 2-6, 8 and 9 on sparring and Bags not moving, or on the end being written at every key.

Cases 7 and 10 pass there too: they guard that nothing changes where nothing should. I will show each run.

### 3c. The five sentences on random plans (the seeded `mulberry32` test, `SessionScriptEditor.test.tsx:1521`)
- **Edits.** A set step's end joins the edits: whole, empty, half, and not after its start, with keystrokes on the way in the first form and only the final value in the second.
- **Sentence 3** now also says: "no new hole or overlap at a step not set, except beside a step the coach typed by hand".
  - The step whose end was just left is typed by hand. If the exception covered it, the test could not fail at `e1fa58d`. So the exception covers a step typed by hand that is not the one just left.
  - **Question:** Overwatch to confirm this reading.
- **Sentence 4**, no step changes its length except the one typed, holds: `retime` keeps lengths in both forms.
- **"A plan with every step set behaves exactly as today."** For seeds whose plan has no step not set, the model of today, in which each box's final value is written and nothing moves, must give the same plan and the same Save body.
- **If a sentence breaks** when I build it, I will say so here and on the PR, and not bend the sentence.
- **INFERRED, a case to watch.** A set step typed by hand that sits between the step typed and a step not set. Bags is `owned` and stays, so it may leave a new overlap at the step not set below it. Sentence 3's exception covers that ("beside a step the coach typed by hand"). I will check that the generator makes such plans.

## 4. Size, files, order
- Only `SessionScriptEditor.tsx` and its tests, and this plan file. INFERRED: about 90-110 lines outside tests:
  - the open box for set ends and `lastEnd`, about 35;
  - the `retime` argument, about 15;
  - the line, `aria-invalid` and the grid cell, about 30;
  - comments.
- No route, role, gate, migration, or data change. Save's words do not change.
- The branch is from #2774's branch. The base is that branch until #2774 merges, then main. Stacked on #2774 (declared).
- One fresh reviewer, as asked.

## 5. Questions
1. The words for a copy with no start yet (2d): `Not finished: type its start, then a whole minute after it, or clear the box.`?
2. The look for `aria-invalid`: the attribute plus a bold line (2d), or a style you name?
3. Sentence 3's exception: not for the step just left (3c)?

Checked, not answered in: Overwatch's 09:47Z comment on #2774; `docs/current/LIVEMIN1_PLAN_B.md` section 0b; the editor and its tests at `e1fa58d`; `app/globals.css` and the four `aria-invalid` uses named in 2d.
