# SESSNOTE-1 plan (PR a: server; PR b: screens)

Lane SESSNOTE-1, started by App Overwatch on 2026-12-11 from REVIEW-3P round 28.
Read-only plan. Nothing is built before "OVERWATCH: GO".
All file:line references are at origin/main `0c89e48` (paths under `apps/web`).

## Findings, re-checked at origin/main

### PR a

**28B-F4 = 28C-F2 (3B-F1, 18I-F2, 20F-F1)** -- a stale athlete page reopens an
auto-closed session when the adult shares or edits a note, clearing its close
record. CONFIRMED (OBSERVED):

- `components/AthleteWorkspace.tsx:2313-2329`: the note save posts the whole row
  to `/api/pilot/sessions/update` with `completed_flag: false` (:2326).
- `components/AthleteWorkspace.tsx:2245-2269`: the page re-reads sessions only
  when the gym day changes, so a same-day page keeps an auto-closed session as
  open.
- `app/api/pilot/sessions/update/route.ts:21-54`: the route does not look at
  whether the stored session is open before writing.
- `src/server/pilot/entities.ts:271` sets `completed_flag = $8`; `:284-295`
  clear `checked_out_at`, `close_method`, `last_activity_at`,
  `inactivity_minutes` whenever `$8` is false (reopen on purpose, comment
  :280-283). The same store path is reached by `app/api/pilot/sessions/route.ts:47-58`
  (a check-in retry with an existing id).
- No screen sends a reopen on purpose: the only `/sessions/update` writers are
  the note save (`completed_flag: false`) and check-out (:2764, `true`);
  check-in (:2613) creates. (OBSERVED by grep of components/ and app/.)

**28C-F8** -- if the audit write or the reply fails after a note save, the adult
is told it did not reach the coach though the coach can read it. CONFIRMED
(OBSERVED):

- `app/api/pilot/sessions/update/route.ts:42-54` writes the session through the
  pool (`entities.ts` `query`, one autocommit statement); `:56-64` writes the
  audit row afterwards in its own statement; any throw lands in `:71-73` as an
  error answer while the note is already stored.
- `components/AthleteWorkspace.tsx:2331` treats any non-OK answer, and `:2341-2347`
  any thrown fetch, as "That did not reach your coach -- try again." (`:3887`
  area, `noteSendFailed`), with no re-read.

### PR b (planned now, built only after PR a merges and its own GO)

**28C-F1** -- CONFIRMED: `AthleteWorkspace.tsx:1592-1596` (`noteAction` null
without `activeSessionRecord`), cleared at check-out (`:2770-2780`
`setActiveSessionRecord(null)`); `RecordDetails.tsx:173-174` past sessions
read-only. The coach still reads the note all gym day
(`src/server/pilot/sessionNotes.ts:96-112`).

**28C-F3** -- CONFIRMED: `CoachWorkspace.tsx:1593` the needs-you list re-reads
on `useRereadOnReturn(..., { everyMs })`; the one-athlete panel loads at
`:2519` and refreshes only by the button at `:4265-4272` (comment `:4258`
"Manual, not polled").

**28C-F4** -- CONFIRMED: `sessionNotes.ts:100-112` and `:266-284` (newest
session of the gym day decides); `CoachWorkspace.tsx:2890` names only
withdrawal and day end.

## The fix

### PR a (server, plus the note-save answer on the athlete page)

1. **A write never reopens a closed session** (28B-F4). In
   `entities.ts` `upsertSession` update mode: `completed_flag` becomes
   `completed_flag or $8` unless the caller passes the new store option
   `reopen: true`; the four close columns are kept whenever the row stays
   closed. So a note share/edit/withdraw (and a check-in retry) on a session
   that was closed -- by check-out or the inactivity sweep -- keeps it closed
   with its close record unchanged, and still stores the note for the writer
   (who reads it, and when, is unchanged: `sessionNotes.ts` is not touched).
   A write that closes an open session behaves exactly as today. No route
   passes `reopen` (no screen offers reopen today); it stays the store's one
   explicit reopen path, used by the existing reopen case in
   `sessionClose.pg.test.ts`. See QUESTION 1.
2. **Session write and its audit row are one transaction** (28C-F8).
   `upsertSession` takes an optional `PoolClient`; `sessions/update/route.ts`
   runs the upsert and `writePilotAuditEvent(..., client)` inside
   `withTransaction` (existing helpers, `db.ts:173`, `audit.ts:26`). The
   medical-restriction read stays before the write, as today. If the audit row
   fails, the note is rolled back, so "did not reach your coach" is true.
3. **An uncertain answer re-reads before saying it failed** (28C-F8).
   `AthleteWorkspace.tsx` `publishSessionNote` only: a 4xx answer is a
   definite refusal (shown as today); a thrown fetch or a 5xx answer is
   uncertain, so the page re-reads the session through the existing
   `POST /api/pilot/sessions/get` and, when the stored note equals what was
   sent, records it as shared ("Your coach can read this."); otherwise, or if
   the re-read fails too, it shows today's failure line. No new words.

Not changed: who may write the note (`isSessionNoteWriter`, the writer-only
WHERE), roles, gates, readers, audit event type/details, check-out, the
inactivity sweep.

### PR b (screens, separate draft PR + plan + GO after PR a merges)

- 28C-F1: after ending training, while the note is still coach-visible that
  gym day, the adult keeps the note box with Update coach / Withdraw from coach
  for that session (the save cannot reopen it after PR a). Lives in
  AthleteWorkspace's session-note hunk; RecordDetails only if needed.
- 28C-F3: no new polling; the panel re-reads through `useRereadOnReturn`
  (no `everyMs`) and when the needs-you list's own re-read changes that
  athlete's entry.
- 28C-F4: behaviour kept; the strip's words at `CoachWorkspace.tsx:2890` add
  that a later session that day replaces it.

## File allowlist

PR a: `app/api/pilot/sessions/update/route.ts`, `src/server/pilot/entities.ts`
(upsertSession only), `components/AthleteWorkspace.tsx` (publishSessionNote
only), and tests: `app/api/pilot/sessions/update/route.test.ts`,
`src/server/pilot/sessionClose.pg.test.ts`, a new
`components/athleteSessionNoteSave.test.tsx` (kept out of
`athleteWorkspace.test.tsx`, which CAPS-1 PR b #2631 holds), this plan file.

PR b: `components/AthleteWorkspace.tsx` (session-note hunks),
`components/CoachWorkspace.tsx` (session-note panel, needs-you strip words),
`components/RecordDetails.tsx` only if the withdraw control lives there, and
their tests.

Held by others, not touched: the AthleteWorkspace sessions hunk
(`loadTrainingCard`, :2079-2113, CAPS-1 PR b #2631), the dashboard
training-ended hunk, RecordDetails minutes line and review picker (AUTOCLOSE-1),
`sessionNotes.ts` (read only). Collision check at plan time: of all open PRs,
only #2631 touches `AthleteWorkspace.tsx` / `athleteWorkspace.test.tsx`
(hunks :1354, :2082-2131, :4927 -- none in publishSessionNote).

## Named test and negative control (PR a)

- Named test: `npm run test:migrations:session-close`
  (`src/server/pilot/sessionClose.pg.test.ts`), new case "a note write keeps a
  closed session closed": auto-closed and checked-out rows each take a writer
  note share, edit and withdraw with `completed_flag: false`; the note is
  stored, `completed_flag`, `checked_out_at`, `close_method`,
  `last_activity_at`, `inactivity_minutes` are unchanged. Runs in CI's
  `migrations` job (entities.ts is under `apps/web/src/server/pilot/`). Local
  run: NOT SURE the container can start the embedded Postgres; I try it once
  and say which.
- Also run: `route.test.ts` (upsert and audit share one transaction client; an
  audit failure rolls back) and `athleteSessionNoteSave.test.tsx` (thrown
  fetch / 503 + re-read showing the note -> "Your coach can read this."; 403 ->
  failure line, no re-read).
- Negative control: the same new cases run against origin/main's source
  (`git stash` of the source files only) and are recorded failing.

## Sizing source

SESSNOTE-1 has no section in docs/content-review/w4-sizing/W4_SIZING.md (searched "SESSNOTE", "28B-F4", "28C-F2"); the brief is the scope.

## Size

PR a: about 90-120 changed lines outside tests (entities ~35, route ~20,
AthleteWorkspace ~40, plan doc aside). PR b: about 120-180.

MIGRATIONS: NONE (both PRs).

## Questions

QUESTION FOR App Overwatch: which action may still reopen a closed session?

- A (Recommended): none through the API for now. The store keeps an explicit
  `reopen: true` option that no route passes; a closed session stays closed
  for every write through `/sessions` and `/sessions/update`. Matches today's
  screens (OBSERVED: no screen sends a reopen).
- B: staff only: a coach/admin write that sends `completed_flag: false` may
  reopen; athlete writes never do.
- C: remove reopening from the store entirely (and its test case).

Plain English: no button in the app reopens a session today, so the simplest
safe rule is that nothing does, while the code keeps one clearly named switch
for a future "reopen" action if Jason ever wants one.

Checked, not answered in: docs/current/OWNER_DECISIONS.md ("reopen",
"auto-close", "check-out"; OD-2026-10-06-024 covers auto-close, not reopen),
docs/current/CLOUD_LANE_RULES.md, this brief.
