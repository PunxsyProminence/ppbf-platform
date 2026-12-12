# VIDPRIV-1 PR b plan: a late playback answer never shows the wrong round (10E-F5); a child switch never shows the other child's player (10E-F9)

Read-only plan. No code changes in this commit. Re-checked at origin/main edd092a (PR a merged there as 6fb92136, #2670).

## Confirmed at origin/main (OBSERVED)
- 10E-F5 CONFIRMED on both pages.
  - `apps/web/app/athlete/video-analysis/page.tsx:144-156`: `openVideo` awaits `GET /api/pilot/video/{id}` and then calls `setActiveVideo` (`:150`), or `setVideoError` (`:152`) when it fails, with no check that this tap is still the latest. Play is offered on every round (`:242`) and on every note's Watch link (`:273`). Tap round A, then round B: if A's answer lands after B's, the player shows A under the B the athlete chose. A late failure for A also puts A's refusal on screen over B, and A's `finally` clears B's "Loading..." (`:154`).
  - `apps/web/app/parent/video/page.tsx:160-174`: the same shape. The only guard (`:166`, `:169`) is the child (`activeChildRef`), not the round, so two rounds of the same child race the same way.
- 10E-F9 CONFIRMED. In `apps/web/app/parent/video/page.tsx:123-127`, the player is cleared (`setActiveVideo(null)`) inside the child effect. React runs that effect after it has already drawn the render where `activeChildId` is child B. That render shows B's name in the heading (`:186-188`, from `activeChild`) above child A's player and notes (`:227` onward). For that one paint, A's footage and coach notes sit under B's name.

## Fix
- 10E-F5, both pages: a per-page "latest open" ticket (`useRef` counter). Each `openVideo` takes the next ticket. After its await, an answer whose ticket is no longer the latest is dropped: no `setActiveVideo`, no `setVideoError`, and no `setLoadingVideoId(null)` (the latest tap owns the loading state). A Close or a child switch also moves the ticket on, so an answer still in flight cannot re-open a player the person closed. The parent page keeps its existing child guard.
- 10E-F9, parent page: the active video is stored with the child it was opened for (`forChildId`). The player and notes are drawn only when that child is the chosen child (`activeVideo && activeVideo.childId === activeChildId`), so the render after a switch draws no player at all, before any effect runs. The effect still clears the state as now.
- Not touched: routes, consent gates, which rounds are listed, what a refusal says, roles (`allowedRoles` unchanged), the picker, notes text, look. No new warnings. MIGRATIONS: NONE.

## Allowlist
`apps/web/app/athlete/video-analysis/page.tsx` (`openVideo`, the Close button, the player condition only), `apps/web/app/parent/video/page.tsx` (`ActiveVideo`, `openVideo`, the child effect, the player condition only), their `page.test.tsx`, and this plan file. On 2026-12-12 no open PR touched either page.

## Test (pass/fail), named
`cd apps/web && npx jest app/athlete/video-analysis/page.test.tsx app/parent/video/page.test.tsx`. New cases use deferred fetches:
1. Athlete page: tap A, then B; B's answer lands first and A's lands late. The player shows B's title and URL, never A's.
2. Athlete page: A fails late, after B opened. No refusal is shown, and B stays.
3. Parent page: the same as 1 for two rounds of one child.
4. Parent page: open a round for child A, then switch to child B. On the very next render, no player and none of A's notes are on screen under B's heading. This is checked synchronously after the switch, before the effect runs.
5. Parent page: Close, then the in-flight answer lands. The player stays closed.

Negative control: the same cases against origin/main's two pages, expected to fail. The output goes in the PR.

## Size
About 30-40 changed lines outside tests.

## Questions
None. Both fixes take the more private outcome: a stale answer is dropped, and no player is drawn under another child's name.
