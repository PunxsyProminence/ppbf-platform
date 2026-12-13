# LIVESESS-1 plan, PR b

Lane LIVESESS-1, wave 2 brief of App Overwatch, 2026-12-12. Checked at origin/main `6cd0b926`.
PR a is #2705: it shares no file with this PR (OVERWATCH GO on #2705, point 3).
Labels: OBSERVED (read in code, file:line), INFERRED. Paths are under `apps/web`.

## Findings, confirmed at origin/main

### 18B-F1, what remains: the live session's "Who is here" warns about training holds only

CONFIRMED.

- **The run route reads holds only.** The run's here tap (`app/api/pilot/session-scripts/runs/[runId]/athletes/route.ts:165-178`) reads only `readStaffHoldWarning`.
  - It reads it when the tap wrote, flipped or lost to the class register (`register.effect` created / flipped / register_newer). OBSERVED.
  - A medical restriction in force is never read there and never named. OBSERVED.
- **The screen has a hold sentence only.** Its line is `registerNote` (`components/SessionRunPresence.tsx:148-151`). It is used for a kept tap (`:503-538`) and for a one-shot tap (`:686-687`). OBSERVED.
- **The Schedule check-in already does both.** OBSERVED.
  - **Read:** `readCheckInRestrictions` (`app/api/pilot/scheduler/route.ts:369-407`).
    - Who: only `MEDICAL_RESTRICTION_WRITER_ROLES` (coach, organization_admin, admin). Any other role gets no key.
    - What: one query through `familyMedicalRestrictionsFor`, giving the OW25-06 A fields `{ on_file, minimum_end_date, release_needed }`, or `{ on_file, details_withheld }` beyond a coach's reach.
    - Failure: a read that throws or takes longer than 2 s is `'unreadable'`. It is logged without the athlete and never fails the mark.
    - It is called at `:1874-1892` and sent as `restriction_note`.
  - **Words:** `checkInRestrictionFrom` and `checkInRestrictionWords` (`app/schedule/page.tsx:280-311`, shown at `:1932-1951`).
    - In force: "No sparring until <day> has passed[ and a physician's release is on file]. The check-in was NOT blocked."
    - Withheld: "The end date and release are not shown to you here. The check-in was NOT blocked."
    - Unreadable: "…whether a USA Boxing medical restriction is in force is UNKNOWN. Do not read this as "none"."

### 31A-F2: after a reload, the last session's finish lines, with names, stay in an old tab

CONFIRMED.

- **Only the console starts the watch.** `prepareSaveQueue()` installs the queue's sign-out / sign-in watch and learns the account (`src/lib/saveQueue.ts:504-507`). It is called only by the live console (`components/SessionScriptLiveDelivery.tsx:559-561`); a grep of `app`, `components` and `src` found no other caller. OBSERVED.
- **With no session live, nothing clears the lines.** The class screen reads the stored finish after a reload (`app/coach/class/page.tsx:159-191`, `showStoredFinish`, with member names and P22 words). It takes them off only on a queue drop (`:120-137`). With no session live there is no console, so the watch is not installed and no drop comes when someone else signs in from another tab. OBSERVED.

Neither was found already fixed.

## Fix

### 18B-F1

1. **Shared server read.** A new module, `src/server/pilot/checkInRestrictionRead.ts`.
   - It takes `readCheckInRestrictions`, its type and its 2 s limit out of `scheduler/route.ts`, word for word.
   - The scheduler route imports it, with no change in meaning. Its bulk check-in uses it too.
2. **The run route reads it too.** It reads it under the same condition as the hold warning, for the same roles (the function's own role check), after the mark is stored. It sends `restriction_note` in the scheduler's shape, or `'unreadable'`.
   - **Beyond reach:** it passes an empty set. On the scheduler, "beyond reach" for a coach means an athlete not live in this gym (`scheduler/route.ts:330-345`). The run route already refuses such an athlete before any write (`sessionRunAthletes.ts:112-114`, `staffRoleReachingAthlete`), and a coach's reach on a run is the whole gym (OD-2026-10-11-007).
   - **What it does not do:** it informs and does not block. A tap by an athlete or parent never reaches this route (`RUN_ROLES`), and the read's own role check adds nothing for them.
3. **Shared client words.** A new `src/lib/checkInRestriction.ts` takes `CheckInRestriction`, `checkInRestrictionFrom` and `checkInRestrictionWords` out of `app/schedule/page.tsx`, word for word. The Schedule imports them, with no change in meaning.
4. **The run's line names it.** `SessionRunPresence` adds a restriction to `registerNote`, after the hold, in the Schedule's words. Wording PROPOSED:
   - in force: "<Name> has a USA Boxing medical restriction on file. No sparring until <day> has passed[ and a physician's release is on file]. The check-in was NOT blocked."
   - withheld (not reachable today, handled anyway): "<Name> has a USA Boxing medical restriction on file. The end date and release are not shown to you here. The check-in was NOT blocked."
   - not read: "Whether <Name> has a USA Boxing medical restriction in force could not be read."
   - none: nothing, as today.

### 31A-F2

`app/coach/class/page.tsx` calls `prepareSaveQueue()` once when it opens. Its existing drop watch (`:120-137`) then takes the stored finish lines off when someone signs in or out from another tab, or another account is confirmed. Nothing else changes.

## Allowlist (PR b)

- `apps/web/src/server/pilot/checkInRestrictionRead.ts` (new)
- `apps/web/app/api/pilot/scheduler/route.ts` (the function moved out, an import added)
- `apps/web/app/api/pilot/session-scripts/runs/[runId]/athletes/route.ts` and its `route.test.ts`
- `apps/web/src/lib/checkInRestriction.ts` (new) and its test
- `apps/web/app/schedule/page.tsx` (the helpers moved out, an import added)
- `apps/web/components/SessionRunPresence.tsx` and `apps/web/components/sessionRunPresence.test.tsx`
- `apps/web/app/coach/class/page.tsx` and `apps/web/app/coach/class/page.test.tsx`
- `docs/current/LIVESESS1_PLAN_B.md` (this file)

None is in PR a (#2705) or on the brief's held list. Checked with `gh api` against every open PR's file list on 2026-12-13: none touches these files.

## Named test

**Route** (`runs/[runId]/athletes/route.test.ts`):
- a tap that writes the register for an athlete with a restriction in force sends `restriction_note` with the three fields;
- with none in force, the key is absent;
- a failed read sends `'unreadable'`, and the mark still answers 200;
- no read when the tap did not write the register.

**Screen** (`sessionRunPresence.test.tsx`): each of the three lines above, for a kept tap and a one-shot tap.

**Class page** (`app/coach/class/page.test.tsx`): reload with no session live, so the stored finish lines show; then a sign-in mark from another tab (the device mark changes), and the lines are gone.

**Unchanged suites:** `app/api/pilot/scheduler/route.test.ts` and the Schedule page tests still pass, which shows the move changed nothing.

**Negative control:** the same new cases against origin/main's source must fail.

## Size

About 150 to 200 changed lines outside tests. Most of it is code moved word for word: about 45 lines of server read and about 30 lines of client helpers, each removed in one place and added in another.

## Questions

None.

Checked, not answered in: nothing is open. The brief rules on "same read, same words, coach and admin roles only, 'could not be read', informs, does not block". The new line's exact words are PROPOSED for Overwatch to change.
