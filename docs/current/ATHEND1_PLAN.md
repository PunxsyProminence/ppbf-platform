# ATHEND-1 plan: End training after the app has closed the session

Lane ATHEND-1, wave 4 brief (App Overwatch, 2026-12-14). Read at origin/main `b7e7568`. Paths under `apps/web`. One build PR, after #2727 (SMALLFIX-1) merges, from a fresh origin/main.

## Findings, confirmed at origin/main (OBSERVED)

- **35A-F1, confirmed.** `components/AthleteWorkspace.tsx:2333` keeps a session the app closed (close_method `auto_inactivity`) held so End training can still answer it. End training (`:3001-3037`) always sends `rpe`, `rpe_method`, `duration_minutes`, `session_type`, `enjoyment`, null when not picked. `src/server/pilot/entities.ts:313-335`: when `completed_flag` true is sent, `rpe`/`rpe_method` take the sent values, and the three "sent at all" flags (`$11`, `$15`, `$17`) are true, so nulls overwrite. A second device pressing End training with nothing picked blanks the answers the first device stored. Close time and method: `:342-355` keep them on a row already closed (`$8 and not completed_flag` is false), so they already stay as the app wrote them.
- **35A-F2, confirmed.** The held branch (`AthleteWorkspace.tsx:2333-2337`) refreshes `storedSessions` but returns before `setActiveSessionRecord`, so `activeSessionRecord.checkInNote` (read by `sharedNote`, `:1613-1615`, and the line "Your coach can read this.", `:4170`) keeps the note from the last full read.
- **35A-F3, confirmed.** `AthleteCorner.tsx:122` says `Training started ${checkedInAt}.` whenever `checkedInAt` is set; `AthleteWorkspace.tsx:3719` passes `checkInTime` even while `heldClosedByApp` (the rail line at `:3429` already checks it). The refused End training line at `:3094` says "your training is still going" also for a held closed session.
- **#2733 tests, confirmed missing.** No test for a second quiet read keeping the form, for a gym-day change dropping it, or for a shared note not reopening the session.

## Fix per finding

- **35A-F1 (server, `entities.ts` `writeSessionRow`).** New parameter: "the athlete is ending a row that is already closed" = `closedBy === 'athlete'` and `$8` true and the row's stored `completed_flag` true. In that case each of `rpe` (with `rpe_method` as a pair), `duration_minutes`, `session_type`, `enjoyment` is `coalesce(sent, stored)`: a blank never replaces, a new answer does. Staff (`closedBy 'staff'`) is unchanged, so a staff correction that clears a value still clears it. Close columns unchanged (already kept). No route, gate, reader or audit change; `closedBy` is already derived from the principal's role in `app/api/pilot/sessions/update/route.ts:62`.
- **35A-F2 (`AthleteWorkspace.tsx` held branch).** Also set `activeSessionRecord.checkInNote` from the held row's `notes` in the new read (same session id only). The notes box (`checkInNotes`, typed and not shared) is not touched.
- **35A-F3.** `AthleteCorner` gets an optional `closedByApp` prop; while true its line reads "The app closed your training session after 20 minutes with nothing saved." in place of "Training started ...". The refused End training line, when the held session is the app-closed one, reads "That did not take. The app closed this session after 20 minutes with nothing saved, and your answers are still here ..." instead of "your training is still going". The connection-drop line likewise drops "It may still be going." for that case.
- **#2733 tests:** added in the new test file below.

## File allowlist

- `apps/web/src/server/pilot/entities.ts`
- `apps/web/components/AthleteWorkspace.tsx`
- `apps/web/components/AthleteCorner.tsx`
- tests: `apps/web/src/server/pilot/sessionClose.pg.test.ts`, new `apps/web/components/athleteWorkspaceAthend1.test.tsx`
- this plan file

Collision check (2026-12-14): of the open PRs only #2727 touches `AthleteWorkspace.tsx` (the End training hold) and `athleteWorkspace.test.tsx`; this lane builds after it merges and does not edit `athleteWorkspace.test.tsx`.

## Named test

`src/server/pilot/sessionClose.pg.test.ts` (embedded Postgres): app-closed row with stored answers; athlete End training with all blanks keeps every answer, close time and method; athlete with a new answer replaces only that one; staff write with blanks clears. Plus `components/athleteWorkspaceAthend1.test.tsx` (jsdom) for F2, F3 and the three #2733 cases. Negative control: the same cases against origin/main's source.

## Size

About 60 changed lines outside tests. MIGRATIONS: NONE. No role, gate, reader, consent rule or audit row changes; no new outgoing message; no AI.

## Questions

None. Ruling source for F1-F3: the brief's section ATHEND-1 (App Overwatch technical ruling). Checked OWNER_DECISIONS.md for close-time rulings (OD-2026-10-06-024 Q4): nothing conflicts.
