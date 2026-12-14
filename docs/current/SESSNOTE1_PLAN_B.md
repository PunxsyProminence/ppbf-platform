# SESSNOTE-1 plan, PR b (screens)

Lane SESSNOTE-1. PR a (#2656) merged as daabb5e9: a write that does not close
a session keeps a closed one closed, with its close record and effort answer;
the session write and its audit row commit together; the athlete page re-reads
after an uncertain note-save answer. This plan is read-only: nothing is built
before "OVERWATCH: GO". File:line references are at origin/main `1e1478a`
(paths under `apps/web`).

## Findings, re-checked at origin/main

**28C-F1** -- after ending training the adult cannot edit or withdraw a note
already shared with the coach, who can still read it all gym day. CONFIRMED
(OBSERVED):

- `components/AthleteWorkspace.tsx:1592-1596`: `noteAction` is null without
  `activeSessionRecord`.
- `:2805` check-out success runs `setActiveSessionRecord(null)`, then
  `:2836` reloads the session list; the "not started" branch (`:3943-3982`)
  offers only the pre-check-in box.
- The coach keeps reading it: `src/server/pilot/sessionNotes.ts:96-112` and
  `:266-284` read the newest session of the gym day with no check on
  `completed_flag`.
- `components/RecordDetails.tsx:173-174`: past sessions are read-only (and
  that file is held by AUTOCLOSE-1 #2652, so the control does not go there).
- Ruling OD-2026-09-25-001: "The athlete must have an intentional way to
  withdraw one" (item 2); "Withdrawal has to reach a coach screen that is
  already open" (item 6).

**28C-F3** -- the needs-you list re-reads on a timer, the one-athlete note
panel does not. CONFIRMED (OBSERVED): `components/CoachWorkspace.tsx:1593`
`useRereadOnReturn(loadSharedSessionNotes, { everyMs: COACH_TILES_REFRESH_MS })`;
the panel reads once on pick (`:3754` -> `loadSessionNote`, `:2495`) and then
only by the "Refresh session note" button (`:4265-4273`; comment `:4258`
"Manual, not polled", a code comment, not a ruling).

**28C-F4** -- a later same-day session with no note hides an earlier shared
note; the strip names only withdrawal and day end. CONFIRMED (OBSERVED):
`sessionNotes.ts:100-112`, `:282-284` (newest session decides, on purpose);
`CoachWorkspace.tsx:2890` "It leaves this list if it is withdrawn, or when the
gym day ends."

## The fix

### 28C-F1 (AthleteWorkspace.tsx, session-note hunks only)

- A derived `endedNoteSession`: when no session is open and the session read
  has loaded, the NEWEST session created on today's gym day (the same choice
  the coach read makes: newest `created_at` that gym day), if it is closed and
  its stored note is a human note (not the no-note placeholder or a system
  line). That is exactly the note the coach can read right now.
- In the Session Log's "not started" branch, above the pre-check-in box, that
  note is shown in its own box with the same status words and the same one
  action at a time the open-session box uses ("Your coach can read this." /
  "Your coach can still read what you shared before. This change is not shared
  yet." / Update coach / Withdraw from coach), with its own draft state so it
  never mixes with the pre-check-in note. One heading line names it as today's
  ended session's note.
- `publishSessionNote` takes the target session as an argument (the open one,
  or the ended one); the write, chain, uncertain-answer re-read and failure
  line are unchanged. After PR a, the write keeps the session closed and its
  effort. On success the ended session's stored note is updated in place, so a
  withdrawal hides the box at once (the coach's read then returns no note).
- Leaves on its own when the coach can no longer read it: a new session that
  day (it is no longer the newest) or the gym day changing (the existing day
  check re-reads sessions).
- No new warnings; who reads the note and when it leaves the coach's view are
  unchanged.

### 28C-F3 (CoachWorkspace.tsx, session-note panel; Overwatch ruling: no new polling)

- `loadSessionNote` gains a background mode (no "loading" flash; same abort
  and supersession checks; a failure still lands in the unavailable state,
  never shown as a withdrawal).
- The panel re-reads in the background through `useRereadOnReturn` with no
  `everyMs` (return to the page / window focus only), for the athlete shown.
  The read the pick already makes is not doubled.
- When the needs-you list's own re-read (`loadSharedSessionNotes`) changes the
  entry for the athlete shown (note text changed, appeared or disappeared),
  the panel re-reads in the background.
- The manual "Refresh session note" button stays; its comment is corrected.

### 28C-F4 (CoachWorkspace.tsx:2890, strip words; Overwatch ruling: keep the behaviour)

- "It leaves this list if it is withdrawn, if a later session that day
  replaces it, or when the gym day ends."

## File allowlist (PR b)

`components/AthleteWorkspace.tsx` (the session-note hunks: `noteAction` /
`sharedNote` derivations near :1580-1600, `publishSessionNote` :2275-2390, the
Session Log not-started branch :3942-3982), `components/CoachWorkspace.tsx`
(`loadSessionNote` :2495-2560, the panel :4200-4275, the strip words :2890),
tests: `components/athleteSessionNoteSave.test.tsx` (this lane's file), a new
`components/coachSessionNoteReread.test.tsx`, `components/coachWorkspaceSharedNotes.test.tsx`
(its line 132 pins the old strip words; no open PR touches it), and this plan
file.
`components/RecordDetails.tsx` is not touched (AUTOCLOSE-1 #2652 holds it).

Collision check at plan time (all open PRs, hunks): AthleteWorkspace.tsx is also
touched by #2652 (:503, :902, :3120), #2639 (:1018), #2631 (:40, :1354,
:2082-2131, :4927); CoachWorkspace.tsx by #2652 (:632, :669). None overlaps the
hunks above. `athleteWorkspace.test.tsx` and `coachWorkspaceHonesty.test.tsx`
(held by #2652/#2639/#2631) are not edited; neither pins the strip words
(grep at plan time: only `coachWorkspaceSharedNotes.test.tsx:132` does).

## Named test and negative control

- Named test: `npx jest components/athleteSessionNoteSave.test.tsx
  components/coachSessionNoteReread.test.tsx`, with cases: after End training
  the shared note shows with Update coach / Withdraw from coach and a
  withdrawal writes the placeholder to that session with completed_flag
  false (the server keeps it closed, PR a); no box when the newest session
  today has no human note, or when a later session started, or for
  yesterday's session; the coach panel re-reads on window focus with no timer;
  the panel re-reads when the needs-you re-read changes that athlete's entry
  and not when it does not; a failed background read shows the unavailable
  line, not a withdrawal; the strip says a later session replaces it.
- Negative control: the same cases against origin/main's source, recorded
  failing.

## Size

About 150-200 changed lines outside tests (AthleteWorkspace ~90-110,
CoachWorkspace ~50-70).

MIGRATIONS: NONE.

## Questions

None. Checked: the brief's Overwatch rulings for 28C-F3 (no new polling;
useRereadOnReturn and the needs-you re-read) and 28C-F4 (keep; words say a
later session replaces it), OD-2026-09-25-001 for 28C-F1,
docs/current/OWNER_DECISIONS.md, docs/current/CLOUD_LANE_RULES.md,
docs/content-review/w4-sizing/W4_SIZING.md (no SESSNOTE section), #2656
comments.
