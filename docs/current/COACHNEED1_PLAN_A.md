# COACHNEED-1 PR a plan: a shared session note is a needs-you item (23B-F4)

Read-only plan. The PR body carries the same text with the STATUS line. Base: origin/main `fb5bbcd`.

## 23B-F4 at origin/main: confirmed (OBSERVED in code), not already fixed

- Write side: `apps/web/components/AthleteWorkspace.tsx:2265-2321` `publishSessionNote` posts the note to `/api/pilot/sessions/update` (`:2279`) and only sets local state after; `:2323` `handleShareNote`; button label `:3872`. Nothing else is sent: no alert, no needs-you item.
- Read side: the only coach reader is `/api/pilot/coach/athlete-session-note` (one athlete per call), called by `components/CoachWorkspace.tsx:2426-2450` `loadSessionNote` and drawn at `:4067-4170` only for the athlete the coach has picked (`:1470` `sessionNoteShown`).
- Needs-you: `CoachWorkspace.tsx:2844-2884` `needsYouCounts` has four counts (escalations, pain, barrier, cards); `:2745-2809` the pager items have escalations, pain and barrier reports; `:2811-2838` the feeds. No session-note count, item or feed. `components/CoachNeedsYouStrip.tsx:44` label doc and `:294-296` the all-clear line name only pain, escalation and barrier.
- Email: `src/server/pilot/emailAlertEvents.ts:424-426` `EVENTS` = safety_escalation, parent_reply, gym_notice, coach_message, family_note, guardian_message. None is a session note. So no email is built here: a new kind is held for Jason's alert-event list (OD-2026-11-20-001).
- The review said "the adult's" note. The note box has no adult condition at origin/main (`isAdultAthlete` is used only at `AthleteWorkspace.tsx:1361` and `:4231`), so the fix covers every athlete's shared note, read by exactly today's readers.

## Fix

1. `src/server/pilot/sessionNotes.ts`: two reads, the barrier-report pattern (ids first, content only for allowed athletes):
   - `listAthletesWithSessionToday(organizationId, now?)`: distinct athlete ids with a `pilot.sessions` row created on today's gym day (same `GYM_TIME_ZONE` day rule as `getTodaySessionNote`). No note text read.
   - `listTodaySharedSessionNotes(organizationId, athleteIds, limit, now?)`: per athlete the NEWEST row of today (`distinct on (athlete_id) ... order by athlete_id, created_at desc`, the row `getTodaySessionNote` reads), joined to `pilot.athletes` for the name; then the same three "no human note" rules in code (`trim() === ''`, `isSystemCheckInNote`), so a withdrawn note (the no-note sentinel, OD-2026-09-25-001) is not listed. Returns `{ athlete_id, athlete_name, note, session_started_at }` (ISO), newest first, `limit` + truncated. The athlete join also requires `deleted_at is null`. No RPE, author or any other column.
2. New route `GET /api/pilot/coach/shared-session-notes` (`app/api/pilot/coach/shared-session-notes/route.ts`): `requirePrincipal` + `requireRole(coach, organization_admin, admin)` (the same three as `athlete-session-note`'s `SESSION_NOTE_READ_ROLES`) + `assertActorCanAccessAthlete` per candidate athlete (a refusal filters; any other error fails the read, as in `barrier-reports/route.ts:34-53`). Since issue #1480 that gate admits every coach of the athlete's own gym and organization admins, for a live athlete (`access.ts:25-39`), as for the pain and barrier feeds on the same strip. Organization from the session only. `limit` via `parseSafeLimit` (25, max 50). `cache-control: private, no-store`. **This is the permission line this plan names**: the readers are exactly those of `athlete-session-note` today, asked per athlete.
3. Registration lines: `apiRouteInventory.json` (one entry), `privacyTiers.ts` `sessions.notes.enforcedBy` gains the new route and `sessionNotes.ts#listTodaySharedSessionNotes`.
4. `CoachWorkspace.tsx`, needs-you hunk only: read the route through `useRereadOnReturn` every `COACH_TILES_REFRESH_MS` and on return to the screen, as the escalations are (review finding); a fifth count "Shared session notes" (`inPager: true`, not safety, href `#coach-needs-you-heading`: the pager is the only list of them); pager items kind "Shared session note", title the athlete's name, meta the session start time, body the note as stored with its line breaks, and the A-FIN-08 caption that the row records no writer (the A-FIN-08 panel shows the same words to the same reader); one feed with loading/error/truncated, failure line "Notes may exist that are not shown here." A failed read is "?" and "not checked", never 0.
5. `CoachNeedsYouStrip.tsx`: label doc and the all-clear line add "shared session note".
6. When does it leave the count: when the athlete withdraws it, or at the end of the gym day (the read is "today's note", the same day rule as A-FIN-08). No "seen" mark: that would need new storage, which this lane is not asked for.

Not changed: `AthleteWorkspace.tsx` (the write is unchanged; no hunk), `emailAlertEvents.ts` (read only), who can read a note, any role or gate on existing routes, audit rows. No new warning; no AI; no migration.

## Allowlist, test, size

- Files: `apps/web/src/server/pilot/sessionNotes.ts`, `apps/web/app/api/pilot/coach/shared-session-notes/route.ts` (new) and `route.test.ts` (new), `apps/web/components/CoachWorkspace.tsx` (needs-you hunk and one load), `apps/web/components/CoachNeedsYouStrip.tsx`, `apps/web/src/server/pilot/apiRouteInventory.json` and `privacyTiers.ts` (one line each, shared add-a-line files: origin/main merged in before READY), tests `src/server/pilot/sessionNotes.test.ts`, new `components/coachWorkspaceSharedNotes.test.tsx`, new `route.realGate.test.ts` (the real access.ts), and one fetch-mock line in each CoachWorkspace suite that mocks every route. This plan file.
- Named test: `cd apps/web && npx jest app/api/pilot/coach/shared-session-notes components/coachWorkspaceSharedNotes.test.tsx`. Cases: coach of record sees the note; a coach without access to that athlete gets nothing about it; athlete and parent roles refused; a withdrawn note, a system note and whitespace are not listed; a database failure in the access check is a 500, not a short list; the home strip shows the count and the item; a failed read shows "?" not 0.
- Negative control: the same cases against origin/main's source (route absent; strip without the count), recorded in the PR before READY.
- Size: about 230 changed lines outside tests.
- Collisions: the file list of every open PR read by REST at plan time: none touches these files.

## PR b preview (own plan and GO after PR a merges): 23B-F5

Confirmed at origin/main: `src/server/pilot/intake.ts:1106-1116` and `:1125-1155` list every barrier report on file; `pilot.coach_observations` (`infra/azure/pilot_slice_postgres.sql:461-472`) has no handled or status column; the route (`app/api/pilot/coach/barrier-reports/route.ts:32`, `:55`) returns all of them; `CoachWorkspace.tsx:2792-2806` puts each in the pager and `:2869` counts all. So a handled report never leaves the count. A handled mark needs storage: the QUESTION FOR App Overwatch is posted as a comment on this PR.
