# ANALYTICS-1 PR b plan: the page never shows an older window's numbers (25D-F3) and says what the drill figure counts (25D-F5 text)

Read-only plan. No code changes in this commit. Re-checked at origin/main cc8384a (PR a merged there; GO for PR b not yet given).

## Confirmed at origin/main (OBSERVED)
- 25D-F3 CONFIRMED. `apps/web/app/coach/performance-analytics/page.tsx:455-474`: the window effect fetches `?window_days=${windowDays}` and then calls `setItems`, `setErrorMessage` and `setLoading(false)` with no check that the window is still the selected one. Taps on 7, then 90: if the 7 answer lands after the 90 answer, the page shows 7-day numbers under the "90 days" button (and a late failure for the old window would blank the new numbers and show an error). The cleanup function does not exist (`:455` effect has no return).
- 25D-F5 text, still true after PR a (merged cc8384a). `page.tsx:484-486` says "...drill work over the window you pick", which is now true for the drill average but not for the "(N active)" count or "Open gaps", which are as of today. `:608-615` labels the figure "Drill completion" with the active count beside it.
- COACHREACH-1 #2609 is still open; it holds the empty-state hunk and the analytics/performance route. Not touched here.

## Fix
- Window effect: a `cancelled` flag set by the effect's cleanup. After the fetch and after the JSON read, an answer whose effect has been cleaned up (window changed or page left) is dropped: no `setItems`, no `setErrorMessage`, no `setLoading`. The newer effect already sets `loading` true itself and owns the final state. The AbortController is not needed (nothing else reads the response); no new request behaviour.
- Header sentence (the same paragraph, `:484-486`): adds "Drill completion averages the drills given in that window; the active count and open gaps are as of today."
- Not touched: the rest-marks reads (`:411-446`, they already drop older reads), the empty-state hunk, the route, which athletes appear, ordering, urgency rules. No role, gate, route, migration or audit row. MIGRATIONS: NONE.

## Allowlist
apps/web/app/coach/performance-analytics/page.tsx (effect at 455-474 and the header paragraph only), apps/web/app/coach/performance-analytics/page.test.tsx, this plan file. Checked against the open PR list: #2609 holds the same page's empty-state hunk only; no overlap with these hunks (merge origin/main in before READY).

## Test (pass/fail), named
`cd apps/web && npx jest app/coach/performance-analytics/page.test.tsx`. New cases with deferred fetches: (1) pick 90 after 28, the 90 answer lands first and the 28 answer lands late: the page shows the 90 numbers; (2) the old window's answer fails late: no error alert and the 90 numbers stay; (3) the header sentence is on the page. Negative control: the same cases run against origin/main's page.tsx; expected to fail, output recorded in the PR.

## Size
About 20 changed lines outside tests.

## Questions
None. The wording of the one header sentence is mine; it only restates PR a's ruling (drill average = drills given in the window; active count and open gaps current).
