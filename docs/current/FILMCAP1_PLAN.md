STATUS: WAITING-FOR-OVERWATCH

# FILMCAP-1 plan: a filmed recording is never lost, and never sent twice

Plan only. Nothing is built until a comment starting "OVERWATCH: GO". Two build PRs, each its own draft from a fresh origin/main after the one before it merges. No migration.

Read at origin/main `750ce917`. Paths are under `apps/web`. Labels: OBSERVED (read in the code at that line), INFERRED.

## Findings, confirmed at origin/main

| Item | Finding | At origin/main |
|---|---|---|
| a1 | 10D-F1: Film Study throws away a recording whose upload failed | CONFIRMED. OBSERVED: `app/coach/video-analysis/capture/page.tsx:75-81` calls `useCameraRecorder` without `keepFailedRecording`, and the hook only holds a file when that flag is on (`components/useCameraRecorder.ts:98, :204, :227`). The page shows "Recording stopped at the ... limit and is being kept. Record again to carry on." at `:261-265`, even when the upload of that take failed. The saved file's name is fixed in the hook as `shadow-capture-...` (`useCameraRecorder.ts:259`). |
| a2 | 11E-F6: Next take and Finish do not wait for a held file of the open take | CONFIRMED. OBSERVED: `app/teach-shadow/capture/page.tsx:963-985`: Next take is disabled only by `busy`, `phase` and the session state; Finish only by `busy` and `phase`. Neither checks `held`. Record already waits (`:927`, `held !== null`). The held panel already says a closed take's file will be refused (`:695-700`). The server refuses a file for a closed take (`app/api/pilot/video/upload/route.ts:245-247, :486`). |
| a3 | 11E-F5: two phones pressing Next take both move on | CONFIRMED. OBSERVED: the page sends only `recording_session_id` (`page.tsx:968`). `advanceTake` (`src/server/pilot/captureSessions.ts:403-440`) locks the session row, closes whatever take is open and makes the next one, with no check of which take the caller saw. Two presses make two new takes; the first new take is closed straight away. The route passes nothing else (`app/api/pilot/video/capture-session/route.ts:355-361`), and `advance_take` has no field check, so an extra field is ignored today (only `set_take_marks` and `set_file_marks` call `refuseOtherFields`, `:202, :237`). |
| a4 | 11E-F2: a saved upload can answer 500 | CONFIRMED. OBSERVED: `upload/route.ts:517-545`: after the row is in, `emitShadowEvent` and `writeShadowTelemetryEvent` are awaited without a catch; either throwing falls to `jsonError` (`:576`), so the phone is told it failed and sends again. |
| b | Every send makes a new row and a new file | CONFIRMED. OBSERVED: `upload/route.ts:375-378`: `videoSessionId = randomUUID()` per request, and the bytes are stored at `${organization}/${videoSessionId}/source.ext` before the row is written. |

Check asked for in a4, done again: no code reads the `video.uploaded` event or metric by name. OBSERVED: a repo-wide search for `video.uploaded` finds only the two writes in `upload/route.ts:519, :538`. Generic readers list every event of a gym (`src/server/pilot/shadowReadModels.ts:653-662` for `shadow_events`, `:776` for `shadow_telemetry_events`), so a write that failed means one entry fewer in those lists, nothing else.

No open PR holds any file below (checked the files of every open PR, 2026-12-14).

## PR a: Film Study keeps a failed recording; takes move on once; a saved upload answers saved (about 170 lines outside tests)

**a1. Film Study holds a failed recording.**
- Turn on `keepFailedRecording` in the Film Study page.
- The hook takes the saved file's name from the page: a new optional `savedFileName` prefix option. Teach Shadow passes nothing and keeps `shadow-capture-`; Film Study passes `film-study-`.
- The same held panel as Teach Shadow: size, Try again, Save to this phone, Discard with the same confirmation. It names the athlete and the title from `held.context`, which is fixed when Record was pressed (`page.tsx:115`). The athlete's name is looked up in the roster the page already holds; if the athlete is not in it, the panel says "the athlete it was recorded for". Changing the athlete box does not touch the held file: it keeps its own context, as today.
- Record waits while a file is held: `aria-disabled` and a guard in its click (the hook's `start` already refuses at `useCameraRecorder.ts:277-280`), with the hook's existing sentence. Not `disabled`: the person has just pressed Stop on that spot.
- "...is being kept. Record again to carry on." is not shown while a file is held.
- A chosen file ("Choose a file instead") is not held: it is still on the phone. No change there.
- Asked of Overwatch, not assumed: Teach Shadow has the same kind of line, "...is being kept. Start the next take to carry on." (`teach-shadow/capture/page.tsx:916`). With a2, Next take waits over a held file of the open take, so that line would contradict the held panel. Plan: hide it there too while a file is held (2 lines). Strike it in the GO if not wanted.

**a2. Next take and Finish wait for a held file of the open take.**
- Only when `held` exists and `held.context.captureTakeId` is the take on screen: both buttons get `aria-disabled="true"` and a guard in the click, and one sentence under them: "A recording for this take has not uploaded. Send it again, save it to this phone, or discard it first."
- A held file for a take that is already closed locks nothing.
- Another phone can still move on; the held panel already says what that means for the file (`:695-700`).
- Not in this lane, and said so in the description: the wider ruling that a late angle is kept for the coach to sort (OD-2026-10-08-005 A-Q10b).

**a3. Two phones pressing Next take move on once.**
- The page sends `capture_take_id` with `advance_take`: the take it showed.
- `advanceTake` takes an optional `shownTakeId`. Under the session lock it already holds, it reads the open take. If `shownTakeId` was sent and the open take is a different one (an id from another session is never the open take), it changes nothing and answers with the open take and `movedOnElsewhere: true`. Otherwise it works as today.
- The route passes the field and answers `moved_on_elsewhere: true` in that case. The page shows that take and says: "Another phone moved on first. This is the take that is open now."
- A request without the field works as today (a page loaded before the release).
- If the session has no open take, there is nothing to compare, and it works as today.

**a4. A saved upload answers as saved.**
- After the row is in, `emitShadowEvent` and `writeShadowTelemetryEvent` each sit in their own try/catch. A failure is logged with the step and the database error code only (no ids, no names), and the answer stays 202.

Allowlist, PR a:
- `app/coach/video-analysis/capture/page.tsx`, `page.test.tsx`
- `app/teach-shadow/capture/page.tsx`, `page.test.tsx`
- `components/useCameraRecorder.ts`, `useCameraRecorder.test.tsx`
- `app/api/pilot/video/capture-session/route.ts`, `route.test.ts`
- `src/server/pilot/captureSessions.ts`, `captureSessions.test.ts`
- `app/api/pilot/video/upload/route.ts`, `route.test.ts`
- a new pg suite `src/server/pilot/captureUploadOnce.pg.test.ts` (two phones on the real database), with its line in `package.json` (a registration file)

## PR b: one recording is stored once, however often it is sent (about 150 lines outside tests)

How it works:
- The hook makes one id with `crypto.randomUUID()` when a recording is finished, keeps it in the held recording, and hands it to the page on every send, the retry included. Each page also makes one when a file is chosen. The page sends it as `video_session_id`.
- The server checks its shape (a UUID; anything else is a 400) and uses it as the row's `video_session_id` in place of `randomUUID()`. A request without it works as today.

Answers asked for:
1. **The table's key.** `pilot.video_sessions.video_session_id text primary key` (OBSERVED: `infra/azure/pilot_slice_postgres_video_sessions_migration.sql:66`). One id can only ever be one row, in any gym. That is why no migration is needed.
2. **What a repeat must match to be "already saved".** The row with that id must have the same `organization_id`, the same `uploaded_by_account_id`, the same `file_size_bytes`, and: for Film Study (no take sent) the same `athlete_id` and no take; for Teach Shadow the same `capture_take_id`. Then the answer is 202 with that row's id, title and status and `already_saved: true`, and nothing is written. Anything else is one plain 409, "That recording could not be matched. Save it to this phone or record again.", the same words whatever did not match, so it tells nothing about the other video, not even that it is in another gym.
3. **Found before any byte is stored.** The lookup runs after every check that runs today and before `uploadPilotVideoFile`. A repeat therefore never writes, overwrites or deletes the first file.
4. **Two sends of one id at once.** Both can pass the lookup. Each stores its bytes under its own path: `${organization}/${video_session_id}/${a fresh attempt id}/source.ext`, so neither can overwrite the other (readers take `blob_path` from the row, OBSERVED `src/server/pilot/videoSessions.ts:37, :55`, `shadowJobProcessor.ts:1140`). The second insert fails on the primary key. The existing clean-up (`upload/route.ts:501-515`) is changed to read the row's `blob_path`: no row, or a row with another path, means this file is not the saved one, and only this request's own file is removed; then the request answers as a repeat (point 2). A row with this request's own path is kept (the insert committed and the answer was lost). A lookup that fails keeps the file, as today.
5. **A repeat after the take has closed.** The repeat lookup runs before the take-closed refusals (`:245` and `:486`), so a file whose first send landed answers "already saved", not 409.
6. **Checks.** Role, rate limit, transport, type, signature, title and notes size, athlete access, capture source, the take's gym, the Teach Shadow "names no athlete" rule and the Film Study "names an athlete" rule all run as they do now, before the lookup, for a first send and a repeat alike. The guardian-consent check stays where it is (the scan sweep), unchanged.
- On the page, an "already saved" answer is treated as saved: the held file is let go, and Teach Shadow re-reads the take.

Allowlist, PR b: `components/useCameraRecorder.ts` and test; both capture pages and their tests; `app/api/pilot/video/upload/route.ts` and `route.test.ts`; `src/server/pilot/captureUploadOnce.pg.test.ts` (the repeat and the two-at-once case on the real database).

## Rules that stay

- Filming for teaching is never blocked by a missing mark (OD-2026-09-28-006). Nothing here adds a gate to Start, Join, Record or Next take beyond a2's held-file wait.
- Film Study footage still names its athlete and never joins a take.
- A held file lives in the page's memory only and is never written to the phone unless the person presses Save to this phone.
- No role, gate, reader, consent rule or audit row changes. No new outgoing message.

## Tests

Named pass/fail test, each PR: `npx jest --runInBand app/coach/video-analysis/capture/page.test.tsx app/teach-shadow/capture/page.test.tsx components/useCameraRecorder.test.tsx app/api/pilot/video/capture-session/route.test.ts app/api/pilot/video/upload/route.test.ts src/server/pilot/captureSessions.test.ts`, and the pg suite `captureUploadOnce.pg.test.ts` against a real Postgres. Negative control: the new cases fail against origin/main's source, recorded in each PR.

Two fresh-context reviewers per PR: one for lost and doubled footage in every order of answers; one for whose footage it is (athlete, take, gym, uploader, an account change while a file is held). On the last: OBSERVED, `components/RoleSessionGate.tsx:64-130` checks the session when the page opens and has no code that watches for a later account change. INFERRED from that: a held file can outlive a sign-in as someone else in another tab; a retry is then checked as that person, as today, and in PR b a different uploader gets the plain 409. The reviewer is asked to test this order.

MIGRATIONS: NONE
