# HOLDREAD-1 plan (build lane, 2026-12-18): the hold board shows another coach's hold change after a return (6A-F1)

Status: PLAN ONLY. No code until "OVERWATCH: GO". Risk HIGH (the medical hold board: safety). Rules from App Overwatch's ruling on the "stale until reload" class and its constraints on this item (2026-12-18): re-read on return, once per return, no polling; only the athletes shown, capped; never show a hold as cleared on a failed or partial re-read; read count per return stated; no new route unless needed.

## Facts at main 2834b8ec (OBSERVED, file:line in apps/web/app/coach/sports-medicine/page.tsx)
| # | Fact | Where |
|---|---|---|
| F1 | The board reads once on mount: the roster, then per athlete one clearance read and one hold read | :250-:305 |
| F2 | Every roster athlete is a row; no paging. "Find an athlete" only narrows what is drawn (`shownRows`); hidden rows keep their reads | :194, :755-756, :938 |
| F3 | A hold is read per athlete: `GET /api/pilot/training-holds?athlete_id=<id>&status=active` (`readActiveHold`, components/clearanceReading.ts:203-205) | clearanceReading.ts |
| F4 | For a coach that route REQUIRES `athlete_id`: "A coach reads holds per athlete, through the same gym-reach gate ... no org-wide hold roster" | app/api/pilot/training-holds/route.ts:223-227 |
| F5 | A clearance that can run out is already re-read by `whenPassed` at its end date | :343-:361 |
| F6 | `refreshHold(athleteId, fallback, justPlaced)` already re-reads one hold, closes the place form when the row turns out held, drops a kept draft that was saved, and with fallback `'keep'` leaves the row as it was if the read fails | :374-:403 |
| F7 | A failed hold read is `hold_read: 'unavailable'` (never "no hold"); `hold: null` + `loaded` is the only "no hold" | :78-:83, :289-:292 |
| F8 | A coach's own lift/place already re-reads that athlete | :519, :558, :590 |

## The plan
1. **When:** `useRereadOnReturn` (the existing hook): on mount it is not used for this (the first read stays as is); a return (visible or focus, once per return, the hook's own 1 s gap, no timer) triggers one re-read pass. Plus my own floor: at most one pass per 60 s, so flicking between tabs does not repeat it.
2. **Which athletes:** only the rows currently shown (`shownRows`: after the Find box), in the order drawn, capped at 25. Rows beyond the cap are not re-read on return; the board says so in one line ("Holds for the first 25 athletes shown are re-checked when you come back; the rest are as of <time>") with the cap's number. Rows that are busy (a write in flight), or whose place form is open, are skipped that pass.
3. **How:** each athlete's hold through the existing `refreshHold(athleteId, 'keep')`, three at a time (not 25 at once). That is one GET of F3's route per athlete shown. Clearance is NOT re-read on return (its own timer covers expiry).
4. **READ COUNT PER RETURN:** at most min(shown rows, 25) GETs of `training-holds`, at most one pass per 60 s; zero while hidden; zero on a timer. With the usual roster in view that is 25 requests per return, 3 in flight. For comparison the first read on open is 2 x roster size.
5. **Failure is never "cleared":**
   - A re-read that fails (network, 5xx, unparseable) keeps the row's last known hold state and marks that row stale: a line "Last checked <time>; the re-check failed" with a "Check again" button (the existing `recheckHold`). A held row stays held; a row that showed no hold keeps saying "no hold as of <time>", not "cleared".
   - A partial pass (some rows read, some failed) applies each row on its own answer; no row's failure changes another row.
   - A 401/403 on a re-read: the row goes to the existing 'unavailable' (access gone: not shown as clear).
   - A row whose last read said `unavailable` and now reads loaded becomes loaded (that is the way back).
6. **Races:** a per-athlete sequence number (as `clearanceReadSeq`): a re-read's answer is dropped if that athlete was written, refreshed or re-read since it started (the write-counter lesson from #2847).
7. **No new route.** Reason: a coach has no org-wide hold list by design (F4); a batch route would have to re-implement the gym-reach gate for many athletes at once, which is the permission surface this change should not touch. The per-athlete route and cap are enough.
8. **Tests (each fails without the change):** a return re-reads only shown rows, capped at 25, 3 at a time, once per 60 s, never while hidden; a hold placed elsewhere appears; a lift elsewhere removes it; a failed re-read keeps a held row held and marks it stale with the time; a failed re-read never turns a held row into "no hold"; a partial pass; 403 -> unavailable; a write in flight skips the row; a stale answer after a write is dropped; busy and open-form rows skipped.

## Size and files
about 250 changed lines outside tests: `app/coach/sports-medicine/page.tsx` (the pass, the stale mark, the one line) and a small pure helper for the pass (new file `components/holdReread.ts`, so it is testable). No server code, no migration.

## Risks I see
- 25 requests per return per coach on a roster this size; the cap and the 60 s floor bound it. If App Overwatch prefers a smaller cap (10?), it is one constant.
- The 25-athlete cap leaves later rows old until reload; the stated line and the per-row stale mark are the safeguards. If the gym's roster is routinely larger than 25 and in view, the cap should be raised or the board paged.
- Marking a row stale adds a line to a safety board: wording is the owner's (Jason's) to approve; proposed words above are not final.

## QUESTION FOR App Overwatch: GO, or change?
Official: approve the plan as written (shown rows only, cap 25, 3 at a time, one pass per 60 s per return, keep last known hold and mark stale on failure, no new route), or change the cap/wording. Recommended: GO as written. Both review lanes review this plan before I build (your condition).
Plain English: when a coach comes back to the medical hold board, it would quietly re-check the holds of the athletes on screen (up to 25) so a hold another coach placed or lifted shows up without a reload. If a check fails it keeps showing what it knew and says "last checked 3:42", it never flips a held child to "clear". No new server endpoint is needed.
Checked, not answered in: ALL-FINDINGS 6A-F1, the training-holds route comments, the board's own comments on failed reads.
