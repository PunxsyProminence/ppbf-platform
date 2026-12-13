# VIDLIST-1 PR a plan: an organization admin pages the Video Analysis list (31C-F2)

Lane VIDLIST-1, App Overwatch wave 2 (2026-12-12). Read at origin/main `6cd0b926`.
The finding is from the outside review (REVIEW-3P) round 31; the ruling quoted
below is App Overwatch's technical ruling, not Jason's.

> Ruling: admins page the same list they already read, with the same cursor.
> No one gets a clip they could not read before: keep the consent and playback
> gates on each row exactly as they are, and prove it. The athlete and parent
> lists stay as they are.

## Finding 31C-F2: CONFIRMED (OBSERVED, read at 6cd0b926)

- `apps/web/app/api/pilot/video/list/route.ts:165-167`: a cursor
  (`before_at`/`before_id`) from any role but `coach`, or with `athlete_id`, is
  a 400 "only for the coach video list".
- `route.ts:301-318`: the organization-admin branch is `order by created_at desc
  limit $2` with no tie-breaker, no cursor and no `has_more`. Default limit 50
  (`route.ts:124`).
- `route.ts:329`: `has_more` is sent only when the coach branch set it.
- `apps/web/app/coach/video-analysis/page.tsx:974`: the page admits `coach` and
  `admin`; it reads the list through `src/lib/coachVideoList.ts` with no athlete.
- `coachVideoList.ts:45-52`: no `has_more` reads as "nothing older", so the
  admin's first read stops at 50 with nothing saying so.
- `coachVideoList.ts:70-95`: a re-read with rows held asks `limit=100`, gets up
  to 100 rows from the admin branch, trims back to the oldest held row and
  returns `more: true` (`:93`), so "Show older" appears; pressing it sends a
  cursor (`page.tsx:762`), which `route.ts:165-167` refuses. The button then
  reads "Try again" (`page.tsx:1182`) and always fails.

## Fix (server only)

`apps/web/app/api/pilot/video/list/route.ts`, organization-admin branch:

1. Admit the cursor for an organization admin's list with no `athlete_id` and
   without `scope=all` (the Video Analysis list). Every other cursor stays the
   400 it is today: athlete, parent, coach naming an athlete, admin naming an
   athlete, admin with `scope=all` (the safeguarding review and refused-team
   filter), unchanged.
2. That list becomes the coach list's paging shape with the admin's own
   predicates unchanged: `organization_id = $1`, the media filter,
   `athleteNotDeletedSql(...)`, plus the same cursor predicate and order the
   coach list uses (`(date_trunc('milliseconds', created_at), video_session_id)
   < ($c, $d)`, `order by date_trunc('milliseconds', created_at) desc,
   video_session_id desc`), `limit + 1`, `has_more`. An older page is the same
   statement as the first with the cursor bound, so it hides exactly what the
   first hides.
3. `has_more` is sent for that list only. Admin with `athlete_id`, admin with
   `scope=all`, and the athlete and parent lists answer exactly as before.

No client change: `coachVideoList.ts` and `video-analysis/page.tsx` already page
on `has_more`. Comments there that say "coach list" get one line each if a
reviewer asks; otherwise untouched.

Not changed: the role gate (`requireRole` line), who reads the list, which rows
the admin branch selects, the consent and playback gates (playback stays in
`app/api/pilot/video/[videoId]`, not in this PR), the family view, the
`scope=all` view, the coach branch.

## Proof that no one gets a clip they could not read before

- Named test asserts the admin's first page and its older page run the same SQL
  text, the first-page params equal origin/main's admin params apart from the
  limit+1 and null cursor, and every origin/main admin predicate
  (`organization_id = $1`, `capture_take_id is null`, the deleted-athlete
  predicate) is in that statement; a deleted athlete's clip is on no page.
- Paging back with `limit=7` reaches every admin-visible clip exactly once,
  across a shared timestamp, and no other.
- `[videoId]` route and its consent gate are outside the allowlist (diff shows
  it untouched).

## File allowlist

- `apps/web/app/api/pilot/video/list/route.ts`
- `apps/web/app/api/pilot/video/list/route.test.ts`
- `docs/current/VIDLIST1_PLAN_A.md` (this plan)

Open PRs checked at 2026-12-12 (#2364, #2408, #2479, #2692-#2699): none touches
these files. None is in the brief's held-file list.

## Named test and negative control

- Pass/fail: `cd apps/web && npx jest app/api/pilot/video/list/route.test.ts`.
- New cases: admin first page `has_more`; admin paging reaches every clip once;
  admin older page is the same statement; admin cursor with `athlete_id` or
  `scope=all` still 400; athlete/parent/coach-with-athlete cursor still 400.
- Two existing cases change meaning under the ruling and are edited, not
  deleted: "a cursor from an organization admin is refused" (now admitted on
  the Video Analysis list; the refused-team admin case stays refused) and
  "every other list answers exactly as before" (moves to admin with
  `athlete_id` and admin `scope=all`).
- Negative control: the new admin cases run against origin/main's `route.ts`
  must fail; recorded in the build PR.

## Size

About 30-50 changed lines in `route.ts`; tests extra.

## PR b (31C-F1), planned in its own draft PR after this one merges

Confirmed at 6cd0b926 (OBSERVED): `app/teach-shadow/capture/page.tsx:883-891`
Finish session posts `action: 'close'`, ending the session for every phone;
`:700-704` the resumed-joined notice names only Finish; the route
`app/api/pilot/video/capture-session/route.ts:181-184, :356` has no leave action (every other POST closes), and
`findMyOpenSession` (`captureSessions.ts:262`) puts a joined session back after
every reload from `pilot.recording_session_joins`. Outline for that plan: a
`leave` action that deletes only the caller's own join row (no migration; the
table exists), and "Leave on this phone" on the page for a joined session,
disabled while a clip is uploading or held, with the reason in words. Its exact
allowlist, test and the held-recording question come in PR b's plan.

## Questions

None for PR a.
