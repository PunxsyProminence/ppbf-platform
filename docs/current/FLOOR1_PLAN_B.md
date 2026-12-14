# FLOOR-1 PR b plan: a lost start reply never claims nothing started (27D-F4), and PR a's Codex follow-up

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO". Line numbers at origin/main 50475f0 (PR a merged as e0e1098).

## Confirmed at origin/main (OBSERVED)

- **27D-F4 confirmed.** `apps/web/src/client/startClassSession.ts:28-29` documents `network` as "No answer arrived: nothing is known to have started"; `:76-78` returns it when the POST throws; `:115-116` words it "Network error -- no session was started." `components/CoachFloorFocus.tsx:265-277` words every outcome but started or already live as "No session was started." and offers Start again. The route commits the start before answering, so a lost reply may have started it. Callers: `CoachFloorFocus.tsx:267`, `app/coach/class/page.tsx:278` and `app/coach/session-scripts/page.tsx:260`; the two pages show `startRefusalWords(outcome)` (`:295`, `:268`).
- Also confirmed, same cause: an answer that is not ok and carries no error code (a gateway's 502/504 page, a 500) falls to `refused` with "The server refused to start the session." (`:98-102`, `:129`), though the start may have committed.
- **PR a follow-up (Codex P2 on #2644, `SessionScriptLiveDelivery.tsx:1252`), confirmed.** After a refusal for someone the levels list had not shown, the resend of the last shown ids depends on `notShown`, which "Keep delivering" clears (`:1791`). With the re-read still failing, the next End session omits `levels_shown` and settles unchecked, though the refusal line said it would not end without them.

## Fix

1. **27D-F4.** When the POST throws, or answers not ok with no error code, or 5xx, `startClassSession` reads the coach's own live run (`fetchOwnLiveRun`, the existing read) before answering:
   - a live run: `already_live` with it. Every caller already opens it (the class screen, as a second press does now).
   - none: a new kind `unconfirmed` with `checked: true`. Words: "No answer came back, so the start may not have gone through. No live session was found when this screen checked again; you can start it again."
   - the read fails too: `unconfirmed` with `checked: false`. Words: "No answer came back, so the start may not have gone through, and this screen could not check. Reload before starting again."
   The `network` kind goes. `startRefusalWords` carries both, so the class page and Session Plans need no edit. `CoachFloorFocus` shows the same words instead of "No session was started.", plus its existing "Open the session page" pointer. Start stays offered in both cases: a second press is safe (the route refuses a second live session and the screen then opens the live one, `:93-96`).
2. **Codex follow-up.** The need to resend the last shown ids is kept per run on its own (a ref set at the refusal), not on the dismissible line. "Keep delivering" still clears the line; a later End session with the list unreadable still sends the last shown ids and is refused again if they are still missing. Cleared only by another run.

No role, gate, reader, audit or route change. No new warning. No migration.

## Allowlist (apps/web)

- `src/client/startClassSession.ts`, `src/client/startClassSession.test.ts`
- `components/CoachFloorFocus.tsx` (start words hunk only), `components/coachFloorFocus.test.tsx`
- `components/SessionScriptLiveDelivery.tsx` (FLOOR-1's levels hunk only), `components/sessionScriptLiveDelivery.test.tsx`
- Open-PR overlap at this plan (`gh api`, every open PR): none of these files. RUNS-1 PR b and DRILLCUE-1 PR b share SessionScriptLiveDelivery.tsx by hunk once open (OVERWATCH on #2644); whoever merges second merges origin/main in first.

## Test (pass/fail, negative control against origin/main's source)

`cd apps/web && npx jest src/client/startClassSession.test.ts components/coachFloorFocus.test.tsx components/sessionScriptLiveDelivery.test.tsx`. New: POST throws + live run → `already_live` with it; + none → `unconfirmed` checked; + read fails → `unconfirmed` unchecked; a 502 with no code and a 500 → the same re-read; a refusal with a code is unchanged; no outcome of a lost reply says "no session was started"; the floor board's words for each; Codex case: refusal, re-read fails, Keep delivering, End again → `levels_shown` is the last shown ids and nothing settles.

## Size

About 60 changed lines outside tests.
