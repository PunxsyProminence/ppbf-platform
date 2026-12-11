# COACHREVIEWS-1 PR a plan: the athlete reads the coach's reviews of their sessions (23B-F2 = 20F-F2)

STATUS: WAITING-FOR-OVERWATCH. Read-only plan; nothing is built before "OVERWATCH: GO".

Ruling applied: OD-2026-10-06-025 ruling 3 ("Build all": a feature the server serves with no screen gets a screen).

## Finding, re-read at origin/main (158730c)
- 23B-F2 / 20F-F2: CONFIRMED, not fixed. OBSERVED:
  - `apps/web/components/RecordDetails.tsx:191-192` draws `SessionCoachReviews` only when `reader === 'staff'`.
  - `apps/web/components/AthleteWorkspace.tsx:3845-3880` ("Your Last Sessions", `recentSessions` = last 5 completed, line 1532) draws no review.
  - The server already serves it: `apps/web/app/api/pilot/coach-reviews/list/route.ts` (roles organization_admin, coach, athlete; `assertActorCanAccessAthlete` on the session's athlete; an athlete gets the family shape `coach_name`, `decision`, `notes`, `approved_flag`, `created_at`, `updated_at`, no coach id, via `toFamilyCoachReviews`).
  - `coach-reviews/get` stays staff-only; the list row already carries decision and notes, so the athlete screen needs only the list.

## Fix
New `components/AthleteCoachReviews.tsx`: given the athlete's `sessionIds`, it reads `GET /api/pilot/coach-reviews/list?session_id=` once per session and draws, read only, under "Your Last Sessions": coach name, date, the decision in the picker's words (`reviewDecisionWords`), and the notes. Each session's read fails alone and says so in one line ("Coach reviews could not be loaded"); a failed read is never shown as "no reviews". A malformed row or another session's row is a failed read (same checks as RecordDetails.tsx:203-207). No review: nothing drawn. AthleteWorkspace.tsx gets one hunk in the "Your Last Sessions" block that renders the component for `recentSessions`. Not widened: sessions older than the latest five are not listed on this screen today and stay so; I will say so rather than add a list.

Who reads is unchanged: no route, role, gate or consent edit. The route's role list excludes the guardian role, so a guardian does not read these here; a minor athlete reads their own as the route allows today. The component calls the route only for the signed-in athlete's own session ids (athlete sign-in branch already guarded by `backendAthleteId`). Staff-only coach session notes (OD-2026-10-10-003 ruling 3) are a different record, not read or shown. No migration, no new warning, no AI.

## File allowlist
`apps/web/components/AthleteCoachReviews.tsx` (new), `apps/web/components/AthleteCoachReviews.test.tsx` (new), `apps/web/components/AthleteWorkspace.tsx` (the "Your Last Sessions" hunk only). RecordDetails.tsx and routes: read only. Held by other lanes and not touched: REREAD-3 (~1150 hunk), SCHED-1 (class registration hunk).

## Test (named, pass/fail)
`npx jest components/AthleteCoachReviews.test.tsx` from apps/web: shows coach name, decision words and notes; shows nothing for no reviews; shows the one-line failure on a 500, a 403 and a malformed row, never "no reviews"; never shows a coach id; asks only the list route (never `coach-reviews/get`). Negative control: the same cases run against origin/main's AthleteWorkspace source (no review drawn) and fail.

## Size
About 150 changed lines outside tests, about 120 in tests. MIGRATIONS: NONE.

## PR b (separate draft PR after PR a merges; plan only here)
"New" mark in-app: needs a per-athlete "last read" point. Client-only storage (e.g. a stored latest `created_at` seen) needs no migration but is per device; a server-side read mark needs a migration. Email: `emailAlertEvents.ts` events are SQL sources over existing rows with `userType` and alert preferences; a `coach_review` event would need an alert-preference kind, and I have not yet confirmed one fits without a migration. PR b's own plan will confirm that and, if it does not fit, ask QUESTION FOR App Overwatch.

## Questions
None for PR a.
