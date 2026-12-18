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

## The plan (revision 2, after lane A's and lane B's FIX on b730f953)
1. **Row state.** Each row gets `hold_read_at` (when its hold was last read successfully; set by the first read, every re-read and every write's refresh). Nothing else about a row's meaning changes.
2. **When.** `useRereadOnReturn` (the existing hook). NOTE the hook calls `read` on MOUNT and again whenever the `read` identity changes (useRereadOnReturn.ts: effect on `[read, everyMs, run]`). So the pass is a STABLE callback (`useCallback` with `[]`): it reads rows, the Find text, the busy set and the sequence numbers through refs, and returns at once when the first load is unfinished or `rows` is empty (that covers the mount run). A change of `rows` or of the Find box therefore starts no pass; a pass's own row updates start no pass. Return events (visible or focus, the hook's 1 s gap, no timer) are the only starts.
3. **Which athletes, and the floor per ROW (not per pass).** From the rows currently shown (after the Find box) choose those whose `hold_read_at` is 60 s old or older and that have no write in flight; order them OLDEST read first; take at most 25 (`HOLD_REREAD_CAP`, one named constant; the gym's real roster size is to be noted next to it from the live app, UNVERIFIED by me). Oldest-first means the cap rotates: rows left out this return are first next return. A return after a quiet minute therefore never skips a stale row.
4. **How.** Each chosen athlete's hold is read through `readActiveHold`, three at a time (not 25 at once); a pass stops starting new rows when its `signal` is aborted (a newer return or unmount). One GET of the existing per-athlete route each. Clearance is NOT re-read on return (its own end-date timer covers expiry).
5. **READ COUNT PER RETURN:** at most min(rows shown and 60 s old, 25) GETs of `training-holds`; zero while hidden; zero on a timer; zero on typing in the Find box or on any row update. Compare the first read on open: 2 x roster.
6. **Never "no hold" on doubt (lane B 1, lane A):**
   - A re-read that FAILS (network, any non-200, unparseable, 401/403; the route cannot tell the board why, and it need not): a row that was showing a hold keeps showing that hold and is marked stale ("last checked hh:mm, the re-check failed", with Check again). A row that was showing NO hold becomes `hold_read: 'unavailable'` (the existing "could not be read" state with the existing Check again), never "no hold". No change to clearanceReading.ts is needed (the status never matters).
   - A row whose last read said unavailable and now reads loaded becomes loaded (the way back).
   - Partial pass: each row applies its own answer; one failure changes no other row.
   - Mid-pass timeout or abort: rows not yet read keep their state and their `hold_read_at`, so they draw their age (point 7); nothing is changed for them.
7. **Every row says how old its "no hold" is (lane A FIX 2, lane B 2).** Any row whose `hold_read_at` is older than `HOLD_AGE_MARK_MS` (2 min) draws "as of hh:mm" beside its hold state, WHATEVER the reason it is old: hidden by the Find box, past the cap, a skipped return, a failed re-read. So a row never reads as freshly clear when it is not. A held row older than that draws the same mark.
8. **Races (lane A FIX 1).** A per-athlete sequence number, bumped at write START (where `setBusy(true)` happens), at write END, by `refreshHold`, and at each re-read start. A re-read's answer is applied only if that athlete's number is unchanged AND the row is not busy at ANSWER time (not only at pass start). This closes the window where a re-read that began before a place POST answers `{hold:null}` after the POST commits and before `refreshHold`'s own read.
9. **Rows with an open place form are NOT skipped (lane B 3).** Only rows with a write in flight are. If a hold appears, the existing `refreshHold` closes the form and keeps the draft (`keptDraftsRef`), as for any refresh. (The server also refuses a second active hold: "Hold already exists ... lift it first", trainingHolds.test.ts:134, :194.)
10. **No new route.** Reason: a coach has no org-wide hold list by design (F4); a batch route would re-implement the gym-reach gate for many athletes at once.
11. **Tests (each fails without the change):** a return re-reads only shown rows 60 s old or more, oldest first, capped, three at a time, never while hidden; a hold placed or lifted elsewhere shows; a failed re-read of a HELD row keeps it held and stale; a failed re-read of a NO-HOLD row becomes unavailable, never "no hold"; 401 and 403 behave like any failure; partial pass; abort stops later rows; mid-pass timeout leaves unread rows untouched and aged; rows older than 2 min (hidden by Find, past the cap) draw "as of"; clearing the Find box starts NO pass but shows the ages; typing and a row update start NO pass (stable callback); the mount run does nothing; a write that starts before the GET and finishes before its answer drops the answer (and `busy at answer time` drops it); an open-form row IS re-read and a hold appearing closes the form and keeps the draft; unavailable to loaded on re-read; the sequence bumps at write start and end.

## Size and files
about 300 changed lines outside tests: `app/coach/sports-medicine/page.tsx` (the pass, `hold_read_at`, the stale and "as of" marks) and a small pure helper (new file `components/holdReread.ts`: choose rows, run three at a time, apply an answer) so it is testable. No server code, no migration, and NOT clearanceReading.ts (shared with Athlete Safety; untouched).

## Risks I see
- 25 requests per return per coach at most; the per-row floor and the cap bound it. One constant (`HOLD_REREAD_CAP`) if App Overwatch wants fewer.
- Rows past the cap or hidden by Find stay old until a return reaches them (oldest first), but each says how old it is.
- The stale and "as of" lines add words to a safety board: functional status text approved by App Overwatch; Jason may change it after his live review.

## QUESTION FOR App Overwatch: GO, or change?
Official: approve the plan as written (shown rows only, cap 25, 3 at a time, one pass per 60 s per return, keep last known hold and mark stale on failure, no new route), or change the cap/wording. Recommended: GO as written. Both review lanes review this plan before I build (your condition).
Plain English: when a coach comes back to the medical hold board, it would quietly re-check the holds of the athletes on screen (up to 25) so a hold another coach placed or lifted shows up without a reload. If a check fails it keeps showing what it knew and says "last checked 3:42", it never flips a held child to "clear". No new server endpoint is needed.
Checked, not answered in: ALL-FINDINGS 6A-F1, the training-holds route comments, the board's own comments on failed reads.
