# ATHWS-1 plan: the athlete's workspace keeps up with the day

Lane ATHWS-1, wave 3 (App Overwatch brief, 2026-12-13). Plan only; nothing built. All file:line read at origin/main 721ae84 (paths under `apps/web`). Labels: OBSERVED = read in code; INFERRED = reasoned.

## Findings, each confirmed at origin/main

| Finding | Status | Evidence |
|---|---|---|
| R1 C-F6 schedule upcoming/finished judged by page-load time | CONFIRMED (OBSERVED) | `components/AthleteWorkspace.tsx:739` `scheduleLists(..., read.readAt)`; `readAt` is set once per read at `:701`. The Cancel button already uses a 15 s ticking `clockMs` (`:652-656`, `:760`). The Today "Next Session" tile has the same flaw: `:631` passes `read.readAt`. |
| 3B-F2 session the app closed the same day still shows active | CONFIRMED, narrowed (OBSERVED) | #2704 changed the words after End training. What remains: `activeSessionRecord` is set only by `loadStoredSessions` (`:2240-2290`), which runs on mount, after the athlete's own actions, and only when the gym day changes (`:2333-2356`, `check()` returns at `:2338` when the day is the same). A session closed elsewhere or by auto-close the same day stays "active" until reload. |
| 3B-F4 check-in form keeps old answers | CONFIRMED (OBSERVED) | `components/AthleteCheckInPanel.tsx:188-219` local state; `handleSubmit` (`:236-`) never clears `answers`, `sleepHours`, `bodyMass`, `note` after success. When the workspace re-reads at gym midnight (`AthleteWorkspace.tsx:2339`) `today` becomes null, the form returns still filled, and a press sends yesterday's answers as today's. |
| 3B-F12 message box wiped after send | CONFIRMED (OBSERVED) | `AthleteWorkspace.tsx:3274` `setCoachMessageBody('')` runs on success; the textarea (`:4996-5003`) is not disabled while sending, so text typed after pressing send is lost. |

Dropped as already fixed or ruled: none. Checked OWNER_DECISIONS for midnight/check-in/auto-close rulings: the auto-close ruling (the Q4 check-out entry) is why a session can close without the athlete; no ruling bears on the fixes below. No open PR touches either file (open PRs read 2026-12-13: dependency bumps and plan PRs only).

## Fix per finding

1. **C-F6.** `AthleteScheduleView` passes `clockMs` (the existing 15 s tick) to `scheduleLists` instead of `read.readAt`. The Today tile (`nextSessionLineFrom`) gets its own 15 s clock the same way and passes it. `scheduleLists` signature is unchanged. No new copy. `readAt` stays in the read type (still used by `useTodaySchedulerRead` in `AthleteImHere`, which is not in my allowlist and is not touched).
2. **3B-F2.** Extend the existing effect at `:2333-2356`: on its existing 60 s timer, and on visibility/focus, when an active session record is held, read the sessions again quietly. A quiet re-read must not set `storedSessionLoad` to `'loading'` (that would flash the panel), so `loadStoredSessions` gets an optional `{ quiet: true }` that skips that one `setStoredSessionLoad('loading')`; a failed quiet read leaves what is on screen as it is (no new warning, no "checked out" claim). A typed-note draft is already protected (`setCheckInNotes((current) => current || open.notes)`, `:2305`). If the re-read shows the session completed, the existing code path sets `activeSessionRecord` to null, as it does today after any read.
3. **3B-F4.** (a) After a successful save the panel clears its answers, sleep, weight, note and extended flag. (b) The panel tracks the gym day (`gymDayIso` from `src/lib/gymTime.ts`, checked on a 60 s timer and on visibility/focus). When the day moves while the form holds typed-but-unsent values, it clears them and shows one line: "What you typed was for yesterday, so it was not sent." (nothing is sent; no new outgoing message). It also calls `onDraftChange` with an empty draft so the workspace's draft ref does not restore them. Nothing typed is sent as today's.
4. **3B-F12.** Keep the raw text that was sent; on success clear the box only when it still equals that text (`setCoachMessageBody((c) => (c === sent ? '' : c))`). Text typed during the send stays.

## Allowlist (exact)

- `components/AthleteWorkspace.tsx`
- `components/AthleteCheckInPanel.tsx`
- tests: `components/athleteWorkspaceAthws1.test.tsx` (new) and, only if an existing assertion pins the old behaviour, the existing `athleteWorkspace*.test.tsx` / `athleteCheckIn*.test.tsx` it fails in.

No route, role, gate, consent rule, reader or audit row changes. MIGRATIONS: NONE. No new outgoing message, no AI, no new button or text class.

## Size

About 120-180 changed lines outside tests. One PR.

## Named test and negative control

`components/athleteWorkspaceAthws1.test.tsx` (fake timers), cases: (1) a class starting between ticks leaves "available" and the tile moves on without a re-read; (2) an active session the server has since completed disappears after the timer / visibility return with no loading flash, and a failed quiet read keeps the screen; (3) save clears the form, and a day rollover with typed values clears them, shows the yesterday line and sends nothing; (4) text typed during a message send survives, an unchanged box clears. Negative control: the same cases run against origin/main's source and must fail; recorded in the PR.

## Reviewers

Two fresh-context subagents before READY: one checks each fix against its finding and edge cases; one checks no role, gate, reader, consent rule or audit row changed meaning.

## Questions

None. Not asked because nothing above needs a ruling.
