# FLOOR-1 PR c plan: the finish answer survives a reload or a return (27D-F5)

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO". Line numbers at origin/main 3505123 (PR a merged as e0e1098, PR b as 36c7b9b). Q2 on #2644 was answered A: the coach's own most recent run, when settled and nothing newer has started; shown until the next start.

## Confirmed at origin/main (OBSERVED)

- **27D-F5 confirmed.** The finish answer is React state only: `apps/web/app/coach/class/page.tsx:87` (`settledLevels`), set only in the console's `onSettled` (`:377-401`). On a reload or a return the page runs `loadLiveRun` (`:152-161`), which reads the live run and nothing of a settled one, so the held-back members, P22's words and the P14 notes with their Seen are gone from the screen.
- What it needs is stored and already read back for a keyed resend: the levels save's audit record (`src/server/pilot/sessionRunAthletes.ts:634-658`), read by `storedContactLevels` (`:667`: levels as stored, deleted members left out, P22's words read again); the P14 showings and their Seen in `pilot.app_note_events`, read back by `sessionRunNotes(..., replay: true)` (`src/server/pilot/appNotes.ts:676`, `recordedShowings` at `:512`), writing nothing.
- No route reads them for a settled run today: `GET /api/pilot/session-scripts/runs` (`app/api/pilot/session-scripts/runs/route.ts:59-117`) answers the live run, `?finished=true` (RUNS-1's list), `?script_id=` and `?classes=today`.

## Fix

1. **Server (`sessionRunAthletes.ts`, one new export, `latestFinishAnswer(actor)`).** Only for an actor who is staff here now (`staffNoteRoleInOrganization`, the same test as the gym list). In one read transaction: the actor's own most recent run (`delivered_by_account_id` = the caller, by start); none, or one not settled (a newer session is live) → `null`. No contact-levels record for it (the finish sent no level, or the idle close settled it) → `null`. Otherwise: `{ run_id, run_state, ended_at, answer }`, `answer` from `storedContactLevels` exactly as a resend reads it. Writes nothing.
2. **Route (`runs/route.ts` GET, `?finish_answer=latest`).** Same role gate and caller as the live read. Adds the P14 notes as a replay (`sessionRunNotes` with `replay: true`, for the saved sparring members; `app_notes: null` if they cannot be read, absent if nobody saved at a sparring level, as the finish answers) and the names of the members the answer names, from `staffPermittedAthletes` (the gym list this caller already reads). Answer: `{ finish: null }` or `{ finish: { run_id, run_state, ended_at, contact_levels, medical_restriction_notes, app_notes?, names } }`. `Cache-Control: no-store`.
3. **Class page (`app/coach/class/page.tsx`, the finish-answer hunk).** When `loadLiveRun` finds no live run and the screen holds no answer of its own (`lastSettled` empty, nothing started meanwhile), it asks for the latest finish answer and, if there is one, shows it where a fresh finish shows it: "This session was recorded as completed/abandoned. It is settled and can no longer be changed from this screen." and `SessionContactLevelsOutcome` under it (which already draws P22's words, the members not saved and the app notes with Seen). It goes at the next start, as a fresh one does. A failed read shows nothing more than today (never "no notes").

Readers unchanged: only the coach who delivered the run, while staff here, as for a resend today; no other role, no athlete outside the caller's gym list; no write, no new audit row, no app-note showing recorded. No new warning. No migration. FinishedSessions.tsx is not touched.

## Allowlist (apps/web)

- `src/server/pilot/sessionRunAthletes.ts` (one export), `src/server/pilot/sessionRunContactLevels.pg.test.ts`
- `app/api/pilot/session-scripts/runs/route.ts` (GET, one param), `app/api/pilot/session-scripts/runs/route.test.ts`
- `app/coach/class/page.tsx` (finish-answer hunk), `app/coach/class/page.test.tsx`
- `src/server/pilot/appNotes.ts`: read only, not changed.
- Open-PR overlap at this plan (`gh api`, every open PR): none of these files.

## Test (pass/fail, negative control against origin/main's source)

`cd apps/web && node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runTestsByPath src/server/pilot/sessionRunContactLevels.pg.test.ts` plus `npx jest app/api/pilot/session-scripts/runs/route.test.ts app/coach/class/page.test.tsx`. New: the latest settled run with levels answers its stored levels and P22's words; a newer live run, no levels record, another coach's run, another gym's run, a deleted member and an actor no longer staff each answer nothing of it; the read writes nothing (audit and app-note-event counts unchanged); the route adds replayed notes with their Seen and names only from the gym list; the page after a reload shows the line, the held-back member and a note with Seen, and drops it at the next start; a failed read adds nothing.

## Size

About 150 changed lines outside tests.
