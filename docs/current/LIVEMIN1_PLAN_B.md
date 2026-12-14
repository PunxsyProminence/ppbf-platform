# LIVEMIN-1 PR b plan: the class screen, the plan page and the editor

Lane LIVEMIN-1 (App build lane, wave 5, 2026-12-14). Plan only; nothing is built before "OVERWATCH: GO" on this PR, and the build starts from a main that holds PR a (#2747).
Read at origin/main `fb4126761f58865649da0643fec2e77c18414f48`, which holds #2735 (`c46028b6`). Paths are under `apps/web`.
Labels: OBSERVED (read in code at that sha, file:line), INFERRED, UNVERIFIED.

PR a (#2747, READY-FOR-MERGE-CHECK at `7b994f9`) supplies what this PR reads and sends: `minutes_set` on every plan step the coach reads (`SessionScriptBlockRow`, `sessionScripts.ts` `BLOCK_FIELDS`), the words `YOU_SET_THE_TIME` / `NO_SET_TIME` with `holdsUnsetMinutes` and `stepMinutesWords` in `src/lib/sessionScriptWords.ts`, and the optional `set_minutes` on an edit and a copy add (`app/api/pilot/session-scripts/route.ts`). The rulings are PR a's: a live step not set reads "You set the time", any other "No set time"; a plan holding a step not set shows each step's own length, never a range.

## 0. OVERWATCH: GO (#2751, read against main `90c512e2`), and what it changed
- Q1: A. The later steps move by the difference in both directions, earlier as well as later.
- Condition 1: the steps that move, and their offsets, are fixed ONCE from the plan as it stood before this step's end was touched (not from the draft before each keystroke), so the end typed now always gives the same plan. Clearing the field puts them back; while the end is not a whole number after the start they stay where they were. Tested keystroke by keystroke on sparring 20-25 with a step nested at 20-25 and bag work 25-33. This replaces "the previous end is the draft's own value before this change" in section 2.
- Condition 2: only the end is empty; the start is shown. Only typing the end sets the minutes.
- Condition 3: `SessionScriptLiveDelivery.tsx:1982` is the "Blocks done" tick list in the end-of-session form, not the jump list; named so in the tests, and the file is searched for every `start_offset_min`.
- Condition 4: a block added after a step not set starts at its placeholder end (as now) and moves with the rest. One test.
- Order: #2747, then WEEKONE-1 PR b (#2754), then this PR. The editor part is built now, stacked on #2747 (declared); the two screens are added from a main that holds #2747 and #2754.
- Allowlist, added: `app/coach/session-scripts/CopyBlockPicker.tsx` (and its test). A copy must carry its source's mark for its end to show empty (section 2, "A copy of a step not set"); the picker already reads the block, so this passes `minutes_set` on, nothing else.

## 0b. App Overwatch's decision of 2026-12-14 (#2751, 07:51Z and 07:56Z): the simpler editor

This replaces condition 1 and the editor part of section 2. After eight review rounds the two-plan design (a hidden base plan with typed ends laid over it) kept drifting, so App Overwatch decided on one plan, the one on screen:
1. While the coach types the end of a step not set, only that box changes.
2. On leaving the box (blur, Enter, or Save, a Move, a Remove or an Add, which finish it first): a whole number after its start is its end (Save sends `set_minutes: true`); empty puts it back at its placeholder length, not set; anything else is half typed, kept exactly as typed until that box is typed again, counted at its placeholder length, and Save refuses it and names the step.
3. Then each later step keeps its distance from the latest end before it, among the steps that ended at or before its start. A step with set minutes whose start or end the coach typed by hand stays where it was put. An end typed on a step not set belongs to that step: it moves with an earlier end and keeps its length.
4. Move, remove and add run `runOn` on the plan shown, a half-typed step at its placeholder length.
5. Accepted: correcting an end after leaving the box can give another plan than typing it right at once, when steps lie inside or beside one another. The plan on screen is what Save sends.
The test: Overwatch's seven cases, one test per button with a box left open and changed, and five sentences checked after every random edit.

## 1. The fault on these screens, confirmed at origin/main

- OBSERVED `components/SessionScriptLiveDelivery.tsx:1708` (the current step's plaque), `:1782` (the running order), `:1982` (the jump list): `${start_offset_min}-${end_offset_min} min`. A sparring step made from a workout reads "10-15 min" and every later step's range sits on the placeholder.
- OBSERVED `app/coach/session-scripts/page.tsx:102-104` `blockWindow`, used at `:899`: the same range on the plan page.
- OBSERVED `app/coach/session-scripts/SessionScriptEditor.tsx:196-203`: the editor fills a step's minute fields with the stored offsets, so a step not set shows "10" and "15" as if typed. `:318-361`: a step is sent only when its title or minutes differ from what is stored, with no way to say the coach typed the placeholder's own minutes.
- Types: `page.tsx:49` and `SessionScriptLiveDelivery.tsx:102` type a step as `SessionScriptBlockRow`, which gains `minutes_set` in PR a; no new read.

## 2. The fix

**Class screen and plan page.** Each of the four places shows `stepMinutesWords(block, holdsUnsetMinutes(plan blocks))`: unchanged "10-15 min" for a plan whose steps are all set; "12 min" for a set step in a plan that holds one not set; "You set the time" on a live step not set (contact above light_technical, read from the step's own `contact_level`); "No set time" on any other. The jump list keeps its "· title" form. The words already exist in PR a; no new class: the existing `plaque` and `t-body` spans.

**Editor** (`SessionScriptEditor.tsx`).
- A step's draft keeps its offsets (as now) and gains `minutesSet` (the stored mark) and `typed` (the coach has typed into a minute field). A step not set and not typed shows its two minute fields EMPTY, with "You set the time" or "No set time" beside them (the same words), never the placeholder numbers.
- Typing into either field of a step not set marks it `typed`. Save sends that step with `set_minutes: true`, so typing the placeholder's own length still sets it (PR a).
- **Overwatch's condition (#2747): the steps after it move by the difference, on screen, before Save.** When the coach changes the end of a step that is not set, every later step whose start is at or after that step's previous end moves by (new end - previous end), start and end together. A step nested inside it (same start, OBSERVED `blocksFromTemplateSteps`: a nested step shares its parent's window) is not moved. The previous end is the draft's own value before this change (the placeholder at first), so typing "4", then "40" moves later steps once by the net difference, never twice. Steps moved this way keep their length, so a later step not set stays not set at the server (a move is not setting it).
- A step not set that is only moved (Move up/down, a remove above it, the shift above) is sent with its new offsets and no `set_minutes`; the server keeps it not set. A title-only change keeps it not set.
- A copy of a step not set shows the same empty fields; typing its minutes sends `set_minutes: true` on the copy add.
- Save checks: a typed step needs whole minutes as now. A step not set and not typed is not checked against its empty fields (its stored offsets are sent if it was moved).
- The editor's existing "minutes from the start" explanation is kept; one line is added under a step not set only.

## 3. Tests shown failing on main first

1. `components/sessionScriptLiveDelivery.test.tsx`: a plan with a live step not set shows "You set the time" on the plaque, the running order and the jump list, own lengths on the others, and no "N-M min". Main: shows "10-15 min".
2. `app/coach/session-scripts/page.test.tsx`: the plan page, same.
3. `app/coach/session-scripts/SessionScriptEditor.test.tsx`:
   a. A step not set shows empty minute fields and its words, not the placeholder numbers.
   b. Typing 20-45 into a sparring step whose placeholder was 20-25 moves the next step from 25-33 to 45-53 on screen before Save; a step nested in the sparring step (20-25) does not move.
   c. Typing "4" then "40" as the end moves later steps once, by the net difference.
   d. Save sends `set_minutes: true` for the typed step only; a moved step not set is sent without it; a title-only change sends no `set_minutes`.
   Main: fails (fields show the numbers; no shift; no field).
A plan whose steps are all set renders exactly as on main (existing tests unchanged).

## 4. Allowlist and size

`components/SessionScriptLiveDelivery.tsx`, `app/coach/session-scripts/page.tsx`, `app/coach/session-scripts/SessionScriptEditor.tsx`; tests `components/sessionScriptLiveDelivery.test.tsx`, `app/coach/session-scripts/page.test.tsx`, `app/coach/session-scripts/SessionScriptEditor.test.tsx`; this plan file. About 120 changed lines outside tests (most in the editor).
Collisions, checked 2026-12-14: no open PR touches these files (#2735, which did, has merged).

## 5. Every lane, added

- No new request and no new read: the screens already read the plan steps; PR a adds the mark to that read.
- Nothing new is taken off a screen while a read runs or fails. No count, badge or "nothing needs you" line uses the steps' minutes.
- The editor's save keeps its present lost-reply handling (`onSaved(null, …)` when the answer cannot be read).

## 6. Who can read what

Unchanged. The three screens are coach screens; no role, gate or `allowedRoles` line is touched. Families and athletes see nothing new from this PR.

## 7. Known limit

- A coach who shortens a step not set (types a length below the placeholder's) moves later steps earlier by the difference, by the same rule. INFERRED that this is what "move by the difference" means in both directions; asked as Q1.
