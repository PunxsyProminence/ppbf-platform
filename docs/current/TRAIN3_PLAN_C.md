STATUS: BUILDING

# TRAIN-3 PR c plan: closed gaps stop being re-suggested from old evidence; a gap move that fails off-screen is said; a parent sees a deferred gap (30C-F1, 30C-F4, 30C-F3)

Read-only plan; nothing built. Checked at origin/main 1e1478a (TRAIN-3 PR b merged as cc199fd). OBSERVED = read in code.

## Findings at origin/main
- 30C-F1 CONFIRMED (OBSERVED). `getOpenGapTypes` (`apps/web/src/server/pilot/progressionSuggestions.ts` ~489-512) keeps a suggestion quiet for open and deferred gaps only, so a COMPLETED gap stops silencing its type at once. Rule 5 (competition loss, derive ~269-285; query `getCompetitionLosses` ~455-484) reads every recorded loss with no date floor: a completed technique gap is suggested again on the next load from the same loss, and confirming it files a duplicate. Rule 3 (stalled assignments) does the same from the same overdue drills. Rules 1, 2, 4, 6, 7 read a rolling window of recent days (rollup, `weeklySessionLoad`, `getTransferReadout`'s `attempted_at >= now() - days`), so their evidence is current by construction.
- 30C-F4 CONFIRMED (OBSERVED). `handleMoveGap` (`apps/web/app/coach/progression-intelligence/page.tsx` ~964-999) writes a refused or unconfirmed move to `gapMoveFailure`, which is drawn only on that gap's card and cleared by `chooseAthlete` (~439). If the coach has picked another athlete, the card is not on screen and nothing is said. Create and assign use the page's `failureFor` (~750) with `setErrorMessage`, which names the athlete.
- 30C-F3 CONFIRMED (OBSERVED), with a correction. The parent page's gap status badge (`apps/web/app/parent/progression-visibility/page.tsx` ~99, ~114-115) maps `deferred: null`, so a parent sees a deferred gap with no status word. The athlete page's table has `deferred: null` too (~173), but it falls back to a neutral filed badge showing the raw status word, so the athlete sees "deferred" (corrected after build; the first plan said "no word").

## Fix per finding
1. 30C-F1: no schema change, no migration. A new read `getClosedGapDays` returns, per athlete and gap type, the day the newest COMPLETED gap of that type was closed (`updated_at` of a completed gap; `moveProgressionGap` sets it on the move and completed is final, so nothing writes it after). Rule 5 stays silent unless `most_recent_competition_date` is later than that day; Rule 3 stays silent unless a stalled assignment's due date is later than that day (adds `max(due_date)` to its query). A gap type with no completed gap behaves exactly as now. Deferred behaviour (PR b) is unchanged. The suggestion text and evidence shape are unchanged.
2. 30C-F4: `handleMoveGap` reports a refused or unconfirmed move through `setErrorMessage(failureFor(athleteId, message))` when the coach is no longer on that athlete, and keeps the on-card message when they still are. Same pattern as create and assign. Success for an athlete no longer selected stays silent, as today. Hunk only in `handleMoveGap`; #2648 (DRILLCUE-1 PR a) lists coach page tests in its plan, so I touch only my hunks and merge origin/main before READY.
3. 30C-F3: the parent's gap badge shows one plain word for a deferred gap, no reason and nothing staff-only. See the question for which word and whether the athlete page matches.

## Files and size
`progressionSuggestions.ts` (the two rule guards, one new read, one `max(due_date)`), the coach progression-intelligence page (one hunk) and its test, `app/parent/progression-visibility/page.tsx` (one badge entry) and its test, new `progressionClosedGapEvidence.pg.test.ts` registered with one `test:migrations` line in `package.json`; the athlete page only if the question answers B. About 120 changed lines outside tests. No role, gate or reader-visibility change; no migration.

## Named test
`progressionClosedGapEvidence.pg.test.ts` (real embedded Postgres): a completed technique gap plus a competition loss dated before the close day gives no Rule 5 suggestion; a loss dated after it does; a completed mental gap and overdue drills due before the close day give no Rule 3 suggestion, one due after does; a type with no completed gap is unchanged; an open or deferred gap still silences. Negative control: the same cases against origin/main's `progressionSuggestions.ts` fail (suggested again). Plus unit tests: a gap move failing after the coach changed athlete shows a named message in the page's error line; the parent page shows the word for a deferred gap and nothing else for it.

## Collision
No open lane holds `progressionSuggestions.ts` (DATAFIX-1 PR c touches ~233-238, after this per Overwatch; merge origin/main before READY). The coach page is shared by hunk with #2648.

## Rulings (Overwatch GO on #2672, comment 7645460841)
1: **B**. Every rolling-window rule (1, 2, 4, 6, 7) stays quiet for a gap type until its own existing window holds only days after the close day (28 days for Rules 1 and 2, the 60-day transfer window for Rule 4, this week plus the four before it, 35 days, for Rules 6 and 7); Rules 3 and 5 wait for evidence dated later than the close day. 2: **A**. "Put off for now" on the parent and the athlete page, nothing else. One more pg case for a windowed rule (closed yesterday with the signal still in the window gives no suggestion; the same signal entirely after the close day does). The two questions below are kept as asked.

QUESTION FOR App Overwatch (answered above): two choices the code cannot settle.
1. Rules 1, 2, 4, 6, 7 read a rolling window, so after a Mark done a still-true signal in the window suggests again. Do you want that kept?
   - A (Recommended): keep it. Only the two rules whose evidence is a dated fact (Rule 5 loss date, Rule 3 due date) wait for evidence later than the close day. A persisting window signal after a completion is a new reading, and the coach can defer instead to silence it.
   - B: also hold the windowed rules quiet until a full window has passed since the close day (needs each rule's window length passed in; about 40 more lines).
2. The word for a deferred gap on family pages. The coach page says "Put off for now" (`STATUS_WORDS`). The athlete page shows no word today either.
   - A (Recommended): both the parent and the athlete page show "Put off for now", so a family sees the same word and the coach page uses it; the athlete page is one more one-line hunk.
   - B: parent only, athlete page left blank (the two pages then differ).
Checked, not answered in: docs/current/OWNER_DECISIONS.md (no ruling on re-suggesting after a completion or on family wording for gap states), the Overwatch comments on #2620 (rulings 1 A and 2 A: wording for the athlete page went to a "words queue"), docs/current/CLOUD_LANE_RULES.md, this brief.

MIGRATIONS: NONE
