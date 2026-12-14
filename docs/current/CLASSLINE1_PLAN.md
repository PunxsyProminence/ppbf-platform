# CLASSLINE-1 plan: what the live class screen says while offline or after a takeover

Lane CLASSLINE-1, wave 4 (App Overwatch, 2026-12-14). Findings 33A-F1, 33B-F1, 33A-F2 from the outside
review, rounds 33 to 35. Each re-read at origin/main `b7e7568` (OBSERVED = read in code at that SHA).
The rulings below are App Overwatch's technical rulings from the wave 4 brief, not Jason's.

One PR. No role, gate, reader, request body or stored record changes. MIGRATIONS: NONE.

## 33A-F1: a kept "here" tap does not say holds and restrictions are unchecked: CONFIRMED

- OBSERVED `apps/web/components/SessionRunPresence.tsx:953`: a waiting row reads
  `Marked here: not saved yet. This page keeps sending it while it stays open.` and nothing about the
  Training Hold or the USA Boxing medical restriction. Those are read by the server only when the tap
  lands (`:554-563`, `hold_warning`, `restriction_note`).
- Fix: on a waiting tap that marks an athlete here (`here === true`) append
  `Holds and restrictions are checked when it saves.` Not on an "Unmarked here" row. Once the tap
  saves, the existing hold and restriction line shows as now. Warns only, blocks nothing
  (OD-2026-10-06-024 Q1, "Warn only, both places").
- Second screen check (search: `grep -rln saveQueue components app src/lib` and `hold_warning`):
  only `app/coach/class/page.tsx` keeps here taps, through `SessionRunPresence`. `SessionNoShows`
  keeps a tap that marks absent (no hold read applies). The Schedule check-in (`app/schedule/page.tsx`)
  and the coach workspace check-in (`components/CoachWorkspace.tsx`) do not use the save queue, so a
  lost tap there is not kept. No second screen has the same gap.
- Same screen, named and left as is: the page's waiting list (`SaveQueueNotice`) names the tap only as
  "Mark an athlete here" with no name, and the screen-reader count line (`:847`) says only how many taps
  wait. The row line is where the athlete is named, so the new sentence goes there only.

## 33B-F1: moved End session notes vanish without a word while the account is re-checked: CONFIRMED

- OBSERVED `apps/web/components/SessionScriptLiveDelivery.tsx:1343-1344`: `olderShown` is empty while
  `saveQueueAccountConfirmed()` is false, and the block at `:2054` renders only when `olderShown` has
  entries. After a takeover in place (`:1407`) the typed notes leave the fields; during a re-check the
  coach sees neither the notes nor any line saying they are kept.
- Fix: while the account is not confirmed and older notes are held for this run, show one line, with no
  words of the notes and no earlier class:
  `Earlier notes are kept. They show again once the page has checked it is still you.`
  (Overwatch's wording in its GO on #2735). Once the account is confirmed the block shows as now. A drop to a different
  account still clears them through the existing generation handler (`:1351-1365`), so the line goes too.

## 33A-F2: a stale "no sessions you can read" line on the attempt log: CONFIRMED

- OBSERVED `apps/web/app/coach/attempt-log/page.tsx:473` sets `noSessionsFor` only when the list is
  empty (`:490`) and never clears it; `:871` shows the line whenever the form is on open floor for that
  athlete. So it stays after the coach picks open floor on purpose, and after a later read returns a
  session.
- Fix: clear `noSessionsFor` when the coach changes the context (the select's `onChange`, `:791`) and
  when a sessions read returns one or more sessions. The automatic flip to open floor on an empty list
  still sets it, so the line shows in the one case it is true.

## Files (allowlist)

- `apps/web/components/SessionRunPresence.tsx`
- `apps/web/components/SessionScriptLiveDelivery.tsx`
- `apps/web/app/coach/attempt-log/page.tsx`
- tests: `apps/web/components/sessionRunPresence.test.tsx`,
  `apps/web/components/sessionScriptLiveDelivery.test.tsx`, `apps/web/app/coach/attempt-log/page.test.tsx`
- this plan file

Open PRs touching these files at plan time: none (every open PR's file list checked).

## Test (pass/fail)

`cd apps/web && npx jest components/sessionRunPresence.test.tsx components/sessionScriptLiveDelivery.test.tsx app/coach/attempt-log/page.test.tsx`
with new cases: a kept here tap names the hold check and a kept unmark does not; moved notes during a
re-check show the kept line with none of their words; the open-floor line clears on a context change and
on a list that returns a session. Negative control: the new cases run against origin/main's source must fail.

## Size

About 30 changed lines outside tests, plus this file.
