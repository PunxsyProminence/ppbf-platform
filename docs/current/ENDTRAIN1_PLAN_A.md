# ENDTRAIN-1 PR a plan: the athlete's own End training (31A-F3, 31A-F1)

Lane ENDTRAIN-1, wave 2, started by App Overwatch 2026-12-12. Read-only plan.
Nothing is built until a comment starting "OVERWATCH: GO".
All paths are under `apps/web/`. Every line number was read at origin/main
`6cd0b926` (labels: OBSERVED = read in code; INFERRED; UNVERIFIED).

## Rulings checked

- OD-2026-09-25-001 (a session note is retractable from the coach's view):
  "Clearing a session note withdraws it from the coach view"; point 3 "After a
  successful withdrawal the coach-readable contract returns no note". 31A-F3 is
  a breach of that ruling. It backs the fix; it does not block it.
- OD-2026-10-06-024 Q4 (auto-close after 20 minutes with nothing saved). The
  fix only names that the app closed the session; it changes no close rule.
- OD-2026-10-06-025 ruling 4 (only the writer changes a note's text): kept.
  The server change below keeps the writer-only check for every caller that
  sends a note.
- No ruling found on what End training does with a typed note that was not
  shared. Searched OWNER_DECISIONS.md for "withdraw", "draft", "unsaved",
  "End training", "closed by the app", "auto_inactivity".

## 31A-F3: End training sends back the note this page last knew. CONFIRMED.

OBSERVED at origin/main:
- `components/AthleteWorkspace.tsx:1531-1543`: `storedNoteRef` holds "the note
  the session row holds right now, as far as this tab knows". It is set only
  from this tab's own record.
- `:2878-2880`: check-out reads that ref (or `record.checkInNote`).
- `:2915`: `notes: storedNote` is sent in the check-out body.
- `src/server/pilot/entities.ts:315`: `notes = case when $13::boolean then $7
  else notes end`. The athlete is the writer (`sessionNotes.ts:42-47`), so the
  stale text is written back. If the adult withdrew the note on another device,
  the coach can read it again. The finding holds.
- `:2953`: the success line says "What you shared is on the session for your
  coach to read" from the same stale value. After a withdrawal on another
  device, that line is false too (found by this lane; same cause).

**Precondition of the ruling: NOT MET at main.** The ruling says "an omitted
note leaves the stored one unchanged on the server. Confirm the server treats a
missing key that way before relying on it." It does not:
- `src/server/pilot/contracts.ts:236`: `notes` is in `SESSION_FIELDS`, the
  required list.
- `src/server/pilot/validation.ts:41-44`: a missing required key throws
  "Missing required fields: notes", a 400 (`:47-50`).
- `src/server/pilot/validation.ts:268`: `requireString(record.notes, 'notes')`.

So a check-out without `notes` is refused today. Omitting the note needs a
server change outside the brief's file list. See QUESTION 1.

### The fix (if QUESTION 1 is answered A)

Server (about 25 lines):
- `src/server/pilot/validation.ts`: `validateSessionPayload` takes an option
  `{ notesOptional: true }`. With it, a body without the `notes` key is
  accepted and the key stays absent (absent kept distinct from any string, the
  same rule `duration_minutes`, `session_type` and `enjoyment` already follow
  at `:273-295`). A `notes` key that is sent is checked exactly as today.
  Without the option nothing changes, so the create route
  (`app/api/pilot/sessions/route.ts`) still requires a note.
- `app/api/pilot/sessions/update/route.ts`: passes `{ notesOptional: true }`.
  One line. No role, gate or audit row changes.
- `src/server/pilot/entities.ts` (`writeSessionRow`, update branch only): one
  more parameter, "was a note sent". `notes = case when $13 and <sent> then $7
  else notes end`. The WHERE guard at `:351` compares the text only when a note
  was sent; the athlete-move half (`$3 = $10`) stays for everyone. The 403 text
  check at `:384-388` likewise compares text only when one was sent. A
  non-writer who omits the note therefore gets what a non-writer who resends
  the stored text gets today: the other columns written, the note untouched.

Client (`components/AthleteWorkspace.tsx`):
- The check-out body no longer carries `notes`. `storedNoteRef` and its
  effect are kept only as far as something else needs them (OBSERVED: check-out at
  `:2878` is the only reader; the share path writes it at `:2445`).
- The wait on `sessionWriteChainRef` stays, so a share or a withdrawal already
  on the wire lands before the session closes.
- The success line no longer guesses the note from page memory. After the
  re-read (`loadStoredSessions`, which will return the rows it read), it says
  "What you shared is on the session for your coach to read" only if the
  re-read row holds a shared note, and "That one is on your card" if it holds
  none. If the re-read fails it says neither.

**A typed note not yet shared** (brief: "must not be lost without a word").
OBSERVED: check-out never reads the box (`:2908-2909` comment) and clears it on
success (`:2928`), so a typed, unshared note disappears without a word today.
See QUESTION 2 for which of two ways. Recommended (A): when the box holds text
that differs from the shared note, the first press of End training does not end
the session. It says, under the button: "Your note is not shared yet. Press
Share with coach to send it to your coach, or press End training again to end without
it." A second press ends the session and the note is not sent. Existing
buttons and text classes only.

## 31A-F1: an auto-closed session reads as an ordinary end. CONFIRMED.

OBSERVED at origin/main:
- `src/server/pilot/sessionAutoClose.ts:190`: the sweep sets
  `close_method = 'auto_inactivity'`.
- `src/server/pilot/entities.ts:340-347`: a later End training on that closed
  row keeps `checked_out_at` and `close_method` as the sweep left them.
- `src/server/pilot/familyRecordView.ts:131`: the athlete's session list
  already carries `close_method` (read only; that file is held by #2695 and is
  not edited).
- `components/AthleteWorkspace.tsx:497-510, :897-908`: the page's
  `StoredSession` drops `close_method`.
- `:3279-3301`: the line reads "Training ended <time>" with no word that the
  app closed it.
- The coach's picker says it: `components/CoachWorkspace.tsx:691`
  (`closedByApp: record.close_method === 'auto_inactivity'`) and `:697-699`
  ("closed by the app at <time>" / "closed by the app").

### The fix

- `StoredSession` gains `closedByApp`, read exactly as the coach's picker
  reads it (`close_method === 'auto_inactivity'`).
- The line takes the latest of today's ended sessions (the one whose time it
  already shows). If the app closed it: "Training ended <time>, closed by the
  app". Otherwise unchanged.
- As built (reviewer correction): this is the rail line shown on the Today
  tabs, which is the line the finding quotes. My Corner's own "Training ended
  today" text lives in `components/AthleteCorner.tsx`, outside the allowlist,
  and is unchanged. No "today, closed by the app" form was built: the sweep
  always stamps `checked_out_at` (`sessionAutoClose.ts:193`), so an auto-closed
  session always has a time.
- Nothing else is added: no new warning, no new message after End training.

## File allowlist

- `components/AthleteWorkspace.tsx` (both findings)
- If QUESTION 1 is A, also: `src/server/pilot/validation.ts`,
  `src/server/pilot/entities.ts` (update branch of `writeSessionRow` only),
  `app/api/pilot/sessions/update/route.ts` (one line)
- Tests:
  - `components/athleteSessionNoteSave.test.tsx` and/or
    `components/athleteWorkspace.test.tsx` (31A-F3 client, unsaved note)
  - `components/athleteWorkspaceCorner.test.tsx` (31A-F1 line)
  - `src/server/pilot/sessionNoteWriterOnly.pg.test.ts` (server: omitted note)
  - `src/server/pilot/validation.test.ts`

Collision check (open PRs read 2026-12-12): no open PR touches any file above.
#2695 touches `familyRecordView.ts` and `sessions/get/route.ts`; this plan only
reads `familyRecordView.ts` and does not touch `sessions/get`. No file on the
brief's held list is edited.

## Named test

`npm run test:migrations:session-note-writer-only` (real embedded Postgres,
through the real update route), with new cases:
- the writer withdraws the note, then a check-out without `notes` closes the
  session and the stored note stays withdrawn (the coach read returns none);
- a check-out without `notes` from a non-writer (coach) leaves the note as is;
- a body with `notes` behaves exactly as before (existing cases unchanged);
- the create route still refuses a body without `notes`.

Plus jsdom cases in the component tests: the check-out body has no `notes` key;
the unsaved-note hold; the "closed by the app" line.

Negative control: the same cases run against origin/main's source must fail
(the server cases get 400 "Missing required fields: notes"; the client case
finds `notes` in the body; the line lacks "closed by the app").

## Size

About 120 changed lines outside tests (client about 80, server about 30,
route 1). One PR. MIGRATIONS: NONE.

## Questions

QUESTION FOR App Overwatch: the ruling's precondition fails (the update route
refuses a body without `notes`); may this PR add the server change?
- A (recommended): add `validation.ts`, `entities.ts` (update branch) and
  `sessions/update/route.ts` to the allowlist, as above. Absent note = stored
  note unchanged, for the update route only; create still requires one.
- B: client only. End training re-reads the session just before writing and
  sends the server's current note. Smaller, but a withdrawal landing between
  the read and the write is still undone, so 31A-F3 is narrowed, not fixed.
- C: drop 31A-F3 from this lane; build 31A-F1 only.
Checked, not answered in: the brief's ENDTRAIN-1 section, CLOUD_LANE_RULES.md,
OWNER_DECISIONS.md (OD-2026-09-25-001, OD-2026-10-06-025),
docs/content-review/w4-sizing/W4_SIZING.md, this PR's comments.

QUESTION FOR App Overwatch: a typed note not yet shared when End training is
pressed?
- A (recommended): the first press holds and says the note is not shared yet
  (share it, or press End training again to end without it); the second press
  ends without it. Nothing typed is lost unless the adult chooses.
- B: End training ends at once and the success line says "The note you typed
  was not shared, so your coach cannot read it." The words are lost, with a
  word.
Checked, not answered in: the same sources.
