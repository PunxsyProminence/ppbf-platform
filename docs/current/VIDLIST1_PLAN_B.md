# VIDLIST-1 PR b plan: "Leave on this phone" for a joined capture session (31C-F1)

Lane VIDLIST-1, App Overwatch wave 2 (2026-12-12). Read at origin/main `6cd0b926`.
The finding is from the outside review (REVIEW-3P) round 31. The brief's words
are App Overwatch's technical ruling, not Jason's:

> Add "Leave on this phone". It ends nothing for the others and loses no
> recorded clip; a clip still uploading finishes first or the button says why
> it must wait.

Posted while PR a (#2703) waits for the release, per OVERWATCH comment
7662291536 item 1. No file is shared with PR a.

## Finding 31C-F1: CONFIRMED (OBSERVED, read at 6cd0b926)

- `apps/web/app/teach-shadow/capture/page.tsx:883-891`: the only way off a
  session on screen is Finish session, which posts `action: 'close'`.
- `apps/web/app/api/pilot/video/capture-session/route.ts:54` (actions: create,
  join, advance_take, close, set_take_marks, set_file_marks) and `:356`
  (`closeRecordingSession`): close ends the session for every phone. There is
  no action that takes one phone off it.
- `page.tsx:700-704`: a coach put back into a session they joined reads
  "Picked up the session you joined. Finish session ends it for every phone."
  and has no other button.
- `apps/web/src/server/pilot/captureSessions.ts:262-297` (`findMyOpenSession`):
  every reload puts the caller back in the newest open session they started or
  joined, from `pilot.recording_session_joins` (written by
  `recordSessionJoin`, `:312`). So a page-only "leave" would come back on the
  next reload: the join row has to go.

## Fix

Server:
1. `captureSessions.ts`: `forgetSessionJoin({ organizationId,
   recordingSessionId, accountId })` deletes the caller's own row in
   `pilot.recording_session_joins` (all three keys bound; nothing else is
   touched). Before the capture-session-joins migration the table is missing
   (42P01): nothing to forget, treated as done, as `recordSessionJoin` does.
2. `capture-session/route.ts`: a `leave` action. It needs
   `recording_session_id`; a session not in the caller's organization is the
   same hidden 404 as today; it calls `forgetSessionJoin` and answers
   `{ ok: true, recording_session_id, state: <the session's state, unchanged> }`.
   It never closes the session, advances a take, or touches files, marks or
   other phones' join rows. The role gate (`requireRole(['organization_admin',
   'coach'])`) is unchanged. See Q1 for the coach who started the session.

Page (`page.tsx`):
3. The page remembers whether the session on screen was joined (set by Join
   session and by the reload lookup's `joined: true`; cleared by Start and by
   taking the session off). For a joined session only, "Leave on this phone"
   (`btn btn--ghost`, beside Finish session) posts `leave` and takes the
   session off this phone (`showSession(null)`), back to Start or Join.
4. It waits while a clip is in flight or kept on the page, and says why, in
   one line under the buttons (existing `t-body` status text):
   - recording: "Stop recording before you leave this session."
   - uploading (in-app recording or a file being added): "A clip is still
     uploading. You can leave when it has finished."
   - a recording kept on this page after a failed upload: "A recording on this
     page has not uploaded. Try again, save it to this phone, or discard it
     before you leave."
   Uploaded clips are already on the server under their take; leaving touches
   none of them.
5. The resumed-joined notice becomes "Picked up the session you joined. Finish
   session ends it for every phone; Leave on this phone takes only this phone
   off it." (Q2.)

Not changed: Finish session and `close`; who may start, join or read a
session; the join code; uploads; takes; marks; Film Study; audit (joins write
no audit row today, and leaving writes none).

## File allowlist

- `apps/web/app/teach-shadow/capture/page.tsx`
- `apps/web/app/teach-shadow/capture/page.test.tsx`
- `apps/web/app/api/pilot/video/capture-session/route.ts`
- `apps/web/app/api/pilot/video/capture-session/route.test.ts`
- `apps/web/src/server/pilot/captureSessions.ts`
- `apps/web/src/server/pilot/captureSessions.test.ts`
- `apps/web/src/server/pilot/captureSessionJoins.pg.test.ts` (one leave case
  against real Postgres; CI's pg job runs it, this sandbox cannot)
- `apps/web/src/server/pilot/apiRouteInventory.json` (the POST row's notes
  name `leave`; shared registration file)
- `docs/current/VIDLIST1_PLAN_B.md` (this plan)

None is in PR a (#2703) or in the brief's held-file list. Open PRs checked
2026-12-12 (#2364, #2408, #2479, #2692-#2699): none touches these files apart
from the shared inventory.

## Named test and negative control

- Pass/fail: `cd apps/web && npx jest app/teach-shadow/capture/page.test.tsx
  app/api/pilot/video/capture-session/route.test.ts
  src/server/pilot/captureSessions.test.ts`.
- Cases: route `leave` deletes only the caller's join row, never calls close,
  404 for another organization's session, refused without
  `recording_session_id`, roles outside the gate still 403; page: a joined
  session shows Leave, a started one does not; Leave posts `leave` and returns
  to Start/Join; disabled with each of the three reasons while recording,
  uploading or holding a recording; Finish unchanged.
- pg: after `leave`, `findMyOpenSession` no longer returns the session for that
  coach, the session stays open, and the other coach's join row and the
  starter's session are untouched.
- Negative control: the page and route cases against origin/main's source
  must fail; recorded in the build PR.

## Size

About 120-160 changed lines outside tests (route ~25, captureSessions ~25,
page ~70, inventory 1).

## Questions for App Overwatch

Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched "joined",
"leave", "VIDSTATE"), docs/current/ACTIVE_WORK.md, the lane brief, this PR.

**Q1. The coach who started the session presses Leave.** Their way back on
reload is `created_by_account_id`, not a join row, so `leave` would forget
nothing and the session would come back.
- A (Recommended): Leave is offered only for a joined session; the server
  refuses `leave` from the coach who started it with "You started this
  session. Finish session ends it." Nothing else changes.
- B: Leave is offered to the starter too and also hides the session from their
  reload lookup (needs a stored "left" mark: a migration, out of this lane's
  scope as written).

**Q2. The resumed-joined notice.** It names only Finish today.
- A (Recommended): add "; Leave on this phone takes only this phone off it."
  so the notice names both buttons.
- B: leave the notice as it is.
