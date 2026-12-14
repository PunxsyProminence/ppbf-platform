# COACHREVIEWS-2 PR a plan: the adult reaches every coach review of their own sessions, and a new one appears after a return (24B-F6, 24E-F12)

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO". Line numbers at origin/main a69b544 (main fb5bbcdd plus later merges; the cited code is unchanged).

## Confirmed at origin/main (OBSERVED)

- **24B-F6 confirmed.** `apps/web/components/AthleteWorkspace.tsx:1607` `recentSessions = storedSessions.filter(completed).slice(0, 5)`; `:3960-3963` hands only those to `<AthleteCoachReviews>`. `components/AthleteCoachReviews.tsx` reads `coach-reviews/list?session_id=` once per id it is given, so a review on the 6th-newest completed session is never asked for. (`storedSessions` is newest first: `getSessionsByAthlete` orders `date desc`; the list read is the sessions list route's own default of 200, which CAPS-1 holds and this lane does not touch.)
- **24E-F12 confirmed.** `AthleteCoachReviews.tsx:91-102` reads in a `useEffect` keyed only on the id string, so nothing is read again on return to the tab. `useRereadOnReturn` (`components/useRereadOnReturn.ts:29`) exists and is used by `FromYourCoach.tsx:57`.
- The route `app/api/pilot/coach-reviews/list/route.ts` is per session (role gate `organization_admin|coach|athlete`, `assertActorCanAccessAthlete`, family shape for athletes). There is no by-athlete read.

## Fix

1. **F6, no route change.** `AthleteWorkspace.tsx` (the reviews hunk only: the `sessions=` prop at ~3962 plus one `const` beside line 1607) passes every completed session, not the 5. The component pages them: it reads the 5 newest sessions first and shows a "Show older reviews" button that reads the next 5 sessions each press, until none are left. If a press finds nothing in those sessions, it says "No reviews in the next older sessions." (a plain line, not a warning). One request per session, as today; no by-athlete route, so the route's readers are unchanged.
2. **F12.** The read becomes a `useCallback` over the visible session ids, run by `useRereadOnReturn`. Reads already held stay on screen during a re-read; a failed re-read of a session shows that session's existing "could not be loaded" line (as today), never "no reviews".
3. **New mark keeps working.** Seen point stays per device in browser storage, from COACHREVIEWS-1 PR b. One fix inside it: when a browser had no point yet, the first settled read becomes this view's baseline (held in state), so a review that arrives on a later return is marked New instead of being swallowed by the point being written. The point is still written only when every visible read loaded.

No role, reader, gate or consent change: the route and who may read are untouched, minors keep exactly today's readers (the screen is the athlete's own view). No new warning, no AI, the alert (email or push) is not built (OD-2026-11-20-001).

## File allowlist

- `apps/web/components/AthleteCoachReviews.tsx`
- `apps/web/components/AthleteWorkspace.tsx` (the reviews hunk only: ~1607 and ~3960)
- `apps/web/components/AthleteCoachReviews.test.tsx` (extended; its source-pin case is updated to the new prop)
- Not touched: the coach-reviews list route, `sessions/list`, any other AthleteWorkspace hunk.

## Test (pass/fail)

`cd apps/web && npx jest components/AthleteCoachReviews.test.tsx`. New cases: (a) 7 completed sessions, review only on the 7th: not drawn at first, only 5 list reads; "Show older reviews" reads the next 5 and draws it; (b) a press that finds nothing says so; (c) a new review arriving while the screen is open appears after a return (visibilitychange), and is marked New; (d) a first-time browser: a review arriving after return is New; (e) a failed re-read shows the failed line for that session only. Existing New-mark, failed-read and no-coach-id cases stay.
Negative control: run the same file against origin/main's two source files; cases (a)-(e) must fail there. Result recorded in the PR.

## Size

About 110 changed lines outside tests (component ~100, workspace ~6). One PR; no PR b needed.
