# LIVESESS-1 plan (PR a, and the outline of PR b)

Lane LIVESESS-1, wave 2 brief of App Overwatch, 2026-12-12. Checked at origin/main `6cd0b926`.
Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED. Paths are under `apps/web`.

## Findings, confirmed at origin/main

### 1. End session refused with `SESSION_RUN_PRESENT_NOT_SHOWN` loses the coach's notes (PR a)

CONFIRMED, with a narrower path than "always".

- OBSERVED: the notes live only in the console's own state: `deviationNote`, `whatWorked`, `whatDidNot` (`components/SessionScriptLiveDelivery.tsx:1231-1233`). They go into the finish body (`:1277-1279`).
- OBSERVED: an End session tapped while offline is kept on the page by the save queue (`keptRunAction`, `:1013-1097`; `mutateRun`, `:1099-1123`). The queue is a module that lives as long as the tab (`src/lib/saveQueue.ts:5-13`). The console is keyed by run and unmounts when the coach leaves the class screen (`app/coach/class/page.tsx:411-412`).
- OBSERVED: when the kept finish is refused with `PRESENT_NOT_SHOWN` and the console is still on the page, the notes stay in its state and the form is shown again (`:1078-1083`, `refusedNotShown`). That part already works.
- OBSERVED, the loss: when the console has left the page by the time the refusal arrives (`onPage.current` false), the refusal handler returns the words "What was entered with it was not recorded. Open the class screen to set their level and end the session again." (`:1081-1082`). The notes were only in the unmounted console's state, so a new console on the class screen opens with empty fields.
- INFERRED, a second path under the same ruling: after an on-page refusal, the coach leaving the class screen before ending again also loses the notes (state only). The ruling says the notes stay "until a save is accepted or the coach clears them", so PR a covers this path too.
- OBSERVED, server side: `src/server/pilot/sessionRunAthletes.ts:445-456` refuses the finish before anything is written; no note is stored. Nothing on the server changes.

### 2. 18B-F1, what remains: the live session's "Who is here" names a training hold only (PR b)

CONFIRMED.

- OBSERVED: the run's here tap reads only `readStaffHoldWarning` (`app/api/pilot/session-scripts/runs/[runId]/athletes/route.ts:170-171`, the brief's `:170-178`). The tap also writes the class register (`register.effect` created / flipped / register_newer).
- OBSERVED: the screen's line has a hold sentence only (`components/SessionRunPresence.tsx:148-151`, `registerNote`).
- OBSERVED, the Schedule check-in already does both: `readCheckInRestrictions` (`app/api/pilot/scheduler/route.ts:375-407`, coach / organization_admin / admin only through `MEDICAL_RESTRICTION_WRITER_ROLES`, `'unreadable'` on a failed or slow read, the details withheld beyond a coach's reach), used at `:1874-1892`; the words are `checkInRestrictionFrom` on `app/schedule/page.tsx:972`.

### 3. 31A-F2: a reload leaves the last session's finish lines, with names, in an old tab (PR b)

CONFIRMED.

- OBSERVED: `prepareSaveQueue()` (which installs the queue's sign-out / sign-in watch and learns the account, `src/lib/saveQueue.ts:504-507`) is called only by the live console (`components/SessionScriptLiveDelivery.tsx:559-561`). A grep of `app`, `components` and `src` found no other caller.
- OBSERVED: after a reload with no session live, the class screen reads the stored finish (`app/coach/class/page.tsx:159-191`, with names) and clears it only on a queue drop (`:120-137`). With no console mounted the watch is not installed, so no drop comes when someone else signs in from another tab.

None of the three was found already fixed.

## PR a: the notes come back to the End session form

**The rule built (App Overwatch's ruling):** the notes come back to the End session form and stay on that device until a save is accepted or the coach clears them. They go to no new reader, and not to another account signed in on the same device.

"Stay on that device" is built as **in the open page's memory only**, as the save queue is (Jason, OD-2026-11-21-006 OW27-34: "A: In the open page; dropped at sign-out"). Nothing is written to localStorage, sessionStorage, IndexedDB or a cookie. A reload or a closed tab loses them, as it loses the kept save itself. The notes were never on the server and are not sent anywhere new.

**Change:**

1. New module `src/lib/finishNotesKept.ts` (in memory, about 60 lines). It holds at most one entry: `{ runId, generation, deviation_note, what_worked, what_did_not }`.
   - `keepFinishNotes(runId, notes)` stores them with `saveQueueGeneration()` at that moment.
   - `finishNotesFor(runId)` returns them only when the run matches, the generation is unchanged and `saveQueueAccountConfirmed()` is true. Otherwise it returns nothing.
   - The entry is forgotten at any drop of the save queue (a sign-out, another account, a 401: the generation changes). It subscribes once to `subscribeSaveQueue`.
   - `forgetFinishNotes(runId)`.
2. `components/SessionScriptLiveDelivery.tsx`:
   - On a `PRESENT_NOT_SHOWN` refusal of a finish (kept or one-shot, on or off the page), keep the notes the refused body carried.
   - When the console opens for a run with notes kept, fill the three fields and open the End session panel. If the account is still being checked, wait for the queue's confirmation first; the notes are not shown until then.
   - When the console leaves the page while notes are kept for its run, keep what the fields hold now. If the coach emptied all three, forget them.
   - Forget them when a finish of that run is saved (or found landed), and when the run is no longer live.
   - The off-page refusal words change from "What was entered with it was not recorded." to "Your notes are kept in the End session form on this page." Wording PROPOSED, Overwatch's to change. No other new words.
   - Nothing else changes: no new reader, no change to what the finish sends.

**Allowlist (PR a):**
- `apps/web/src/lib/finishNotesKept.ts` (new)
- `apps/web/src/lib/finishNotesKept.test.ts` (new)
- `apps/web/components/SessionScriptLiveDelivery.tsx`
- `apps/web/components/sessionScriptLiveDelivery.test.tsx`
- `docs/current/LIVESESS1_PLAN_A.md` (this file)

**Named pass/fail test:** `npx jest components/sessionScriptLiveDelivery.test.tsx -t "refused finish keeps the notes"` (new describe block), plus `src/lib/finishNotesKept.test.ts`. Cases:
- a kept finish with three notes, refused off the page: the console opened again for that run shows the three notes in the open End session form;
- the same, refused on the page and the coach then leaves and comes back: notes back;
- a queue drop (sign-out / another account) between the refusal and the return: the fields are empty and no note text is anywhere in the page;
- while the account is being checked again: not shown until it is confirmed;
- the coach clears the three fields and leaves: nothing comes back;
- a later finish of the run saved: nothing kept;
- another run's console: nothing shown.

**Negative control:** the same cases run against origin/main's `SessionScriptLiveDelivery.tsx` (the new module present but not called) must fail on "notes back". Recorded in the PR.

**Size:** about 60 lines in the new module and about 60 lines in the console, outside tests.

**Reviewers:** two fresh-context subagents as the brief says (fix against the finding; no role, gate, reader, consent rule or audit row changed meaning across roles and organizations).

## PR b (outline only; its own plan once PR a merges)

- **18B-F1:** the run's here tap route reads restrictions with the same read as the Schedule check-in, for the same roles, after the mark is stored, and sends `restriction_note` (or `'unreadable'`). `SessionRunPresence` says it with the Schedule's words, and "could not be read" when the read failed. It informs and blocks nothing. To use the same read, `readCheckInRestrictions` moves out of `scheduler/route.ts` into a shared server module with no change in meaning, and the Schedule's words become a shared helper. Expected files: the athletes route and its test, `SessionRunPresence.tsx` and its test, `app/api/pilot/scheduler/route.ts` (moved import only), a new shared module, `app/schedule/page.tsx` (import only).
- **31A-F2:** `app/coach/class/page.tsx` calls `prepareSaveQueue()` when it opens, so its existing drop watch clears the stored finish lines when someone signs in from another tab. Test: a reload with no live run, then a sign-in mark from another tab, takes the lines off.
- Estimated size: about 150 to 200 lines outside tests.

## Files other open PRs hold

Checked with `gh api` against every open PR's file list on 2026-12-12: none touches `SessionScriptLiveDelivery.tsx`, its test, `saveQueue.ts`, `app/coach/class/`, `SessionRunPresence.tsx`, the run athletes route, `sessionRunAthletes.ts` or `scheduler/route.ts`. None of them is on the brief's held list.

## Questions

None. Checked, not answered in, because nothing is open: the brief's ruling covers the notes; OD-2026-11-21-006 covers in-memory only.

## After OVERWATCH: GO (comment 7662291998)

GO for PR a, with two additions, both built:
1. New text typed in a field since is never overwritten. The kept text for that field is shown below the fields as older text, with words saying what happened (`OLDER_NOTES_WORDS`, PROPOSED) and a "Clear older notes" button (new control, `btn btn--ghost`). The older text is never sent with a finish.
2. Kept notes belong to the account that typed them: they are kept only when the finish was tied to an account (kept by the save queue, or sent while the account was confirmed) and no drop came since it was sent, and they go at any drop. The save queue drops at every account change (`saveQueue.ts` `confirmAccount` → `dropAll`), so another account never meets them. Tested with another account ending the same run.

Size as built: about 290 lines outside tests (the new module is about half comments), more than the 120 estimated.
