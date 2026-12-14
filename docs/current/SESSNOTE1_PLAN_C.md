# SESSNOTE-1 plan, PR c: every note shared that gym day stays visible until withdrawn or the day ends

Lane SESSNOTE-1. PR a (#2656, daabb5e9) and PR b (#2663, e23605ad) have
merged. This PR carries out Overwatch's decision of 2026-12-12 04:59 on #2663:

> every note an athlete shared that gym day stays visible to the coach until
> it is withdrawn or the day ends. A later session no longer hides an earlier
> one. This replaces my earlier "words only" instruction for F4.

That is an AI decision under Jason's words "i am going to let AI finsih an
approve everything, ill review everything at the end of the build"
(2026-12-11). It is not his own ruling. Basis cited: OD-2026-09-25-003 item 1
and OD-2026-09-25-001.

This plan is read-only: nothing is built before "OVERWATCH: GO". File:line
references are at origin/main `63914a5` (paths under `apps/web`).

## What is true today (OBSERVED)

- `src/server/pilot/sessionNotes.ts:92-136`. `getTodaySessionNote` reads only
  the NEWEST session row of the gym day (`order by created_at desc limit 1`,
  `:103-112`). If that row's note is empty, a placeholder or system text, it
  answers `{ note: null }`, even when an earlier session that day carries a
  shared note.
- `sessionNotes.ts:256-296`. `listTodaySharedSessionNotes` takes `distinct on
  (athlete_id) ... order by athlete_id, created_at desc` (`:266-274`): one row
  per athlete, the newest. The comment at `:282-284` says the newest row
  decides.
- `app/api/pilot/coach/athlete-session-note/route.ts:63-70`. It answers `{ today,
  session_running }`, where `today` is `{ note } | null`.
- `app/api/pilot/coach/shared-session-notes/route.ts:39-61`. It answers
  `sharedNotes`, one entry per athlete.
- `components/CoachWorkspace.tsx`:
  - `:1040-1066` `parseSessionNote` reads `today.note`.
  - `:4280-4300` the panel shows one note.
  - `:2939-2949` one needs-you item per athlete, id `session-note:<athlete_id>`.
  - `:2948` strip words name "a later session that day replaces it" (PR b).
  - `:2596` PR b's change key reads one note per athlete.
- `components/AthleteWorkspace.tsx`. PR b's `endedNoteSession` offers only the
  NEWEST session of today, and only while no session is open.
- `src/server/pilot/apiRouteInventory.json:5741`. The shared-session-notes
  entry says "Same gym-day and newest-row rule as getTodaySessionNote".

## Condition 5: other readers (checked first)

The only non-test callers of `getTodaySessionNote` and
`listTodaySharedSessionNotes` are the two coach routes above. Checked by grep
of `app/`, `src/` and `components/` at origin/main, which finds only those
routes plus `privacyTiers.ts:237-239`, which names them as enforcement points.
No other reader would show more than today. **No CONFLICT.**

## The fix

### Server (`sessionNotes.ts`, the two routes)

- `getTodaySessionNote` returns every human note on the athlete's sessions
  created on today's gym day, newest first: `{ notes: [{ note,
  session_started_at }] }`. If there are sessions today but no human note, it
  returns `{ notes: [] }`; with no session today, `null` as before.
  - The same three "no human note" forms are dropped: empty, the no-note
    placeholder a withdrawal stores, and the historical readiness line.
  - Yesterday's rows never show: it uses the same gym-day reduction.
- To keep older screens working, the answer also keeps `note`: the newest
  human note, or null.
- `listTodaySharedSessionNotes` returns one entry per shared note: per
  athlete, per session that day. Same fields: athlete name, note as stored,
  session start. The order is newest session first, and the limit and
  `truncated` now count notes.
- The readers stay the same:
  - same roles: `coach`, `organization_admin`, `admin`;
  - `assertActorCanAccessAthlete` per athlete;
  - no new route, role or family view;
  - no columns beyond today's.

### Coach screen (`CoachWorkspace.tsx`, the session-note panel and the needs-you hunks)

- The panel lists each of today's shared notes, newest first, each with its
  session start time and the existing attribution line.
- The panel's "no note" and "no session today" lines are unchanged.
- A needs-you item is shown per shared note, with id `session-note:<athlete_id>:<session_started_at>`.
- **Condition 4:** the strip words go back to "It leaves this list if it is
  withdrawn, or when the gym day ends."
- PR b's change detection compares the athlete's full set of shared notes, not
  one note, so a withdrawal of any one of them re-reads the panel.

### Athlete screen (`AthleteWorkspace.tsx`, the session-note hunks)

**Condition 2:** the athlete sees each note still shared that day and can
withdraw or update each one on its own, after check-out too, and also while a
later session is open.

- PR b's single ended-note box becomes one box per ended session of today that
  holds a human note. It is shown in the Session Log whether or not a session
  is open, with its own draft and send state per session.
- The open session keeps its own box as today.
- Words: each box is headed by its session's start time ("Your note from the
  session you started at 5:10 PM"). The status and action words stay the same
  as today's boxes. No new warnings.

### Inventory

`apiRouteInventory.json`:
- the shared-session-notes entry's "newest-row rule" sentence;
- the athlete-session-note entry's note.

This is a shared add-a-line file: origin/main is merged in before READY.

## File allowlist (PR c)

- `src/server/pilot/sessionNotes.ts`
- `app/api/pilot/coach/athlete-session-note/route.ts`
- `app/api/pilot/coach/shared-session-notes/route.ts`
- `components/CoachWorkspace.tsx`: the session-note panel, `parseSessionNote`,
  the needs-you session-note items, strip words, and PR b's change key.
- `components/AthleteWorkspace.tsx`: the session-note hunks only.
- `src/server/pilot/apiRouteInventory.json`: the two entries' notes.
- Tests:
  - `src/server/pilot/sessionNotes.test.ts`
  - `app/api/pilot/coach/athlete-session-note/route.test.ts`
  - `app/api/pilot/coach/shared-session-notes/route.test.ts` and `route.realGate.test.ts`
  - `src/server/pilot/sessionNoteWriterOnly.pg.test.ts`
  - `components/athleteSessionNoteSave.test.tsx`
  - `components/coachSessionNoteReread.test.tsx`
  - `components/coachWorkspaceSharedNotes.test.tsx`
  - `components/coachWellnessCheckIn.test.tsx` (panel cases)
- This plan file.

Collision check at plan time (all open PRs, file lists): none touches these
files except `apiRouteInventory.json`, which #2679, #2678, #2676, #2664, #2640
and #2597 touch at other entries (lines 958-17955, not 5696-5741). That is the
registration-file exception: merge origin/main in before READY.

## Named test and negative control

- Named test: `npm run test:migrations:session-note-writer-only`, with new
  cases on real Postgres:
  - two sessions today, both with notes: both returned by both reads;
  - the later session has no note: the earlier note still shows;
  - withdraw the earlier one: only the later shows;
  - yesterday's note, a system note and the placeholder never show;
  - a coach without access reads nothing (the existing gate).
- Plus `npx jest components/athleteSessionNoteSave.test.tsx
  components/coachSessionNoteReread.test.tsx
  components/coachWorkspaceSharedNotes.test.tsx`:
  - one box per still-shared note, each withdrawable on its own, also while a
    session is open;
  - the panel lists each note;
  - one needs-you item per note;
  - the strip words.
- Negative control: the same cases against origin/main's source, recorded
  failing.

## Size

About 220-280 changed lines outside tests:
- `sessionNotes.ts` and the routes, about 70;
- `CoachWorkspace.tsx`, about 70;
- `AthleteWorkspace.tsx`, about 90;
- inventory, 2.

## Questions

QUESTION FOR App Overwatch: should the one-athlete read keep the old single
`note` field next to the new list?
- A (Recommended): yes, `today: { note, notes }`. `note` is the newest human
  note, so any older client still renders, and the new screen reads `notes`.
- B: replace it with `notes` only, and update every consumer in this PR.

Plain English: keeping the old field costs one line and means nothing breaks
if an old copy of the coach screen is still open during the release.

Checked, not answered in: the 04:59 decision on #2663, the brief,
docs/current/OWNER_DECISIONS.md (OD-2026-09-25-001, OD-2026-09-25-003),
docs/current/CLOUD_LANE_RULES.md.
