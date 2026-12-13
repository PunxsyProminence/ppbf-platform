# COACHHOME-1 PR a plan: two honesty fixes on the coach's home (31B-F6, 31B-F8)

Read at origin/main `6cd0b926`. Paths are under `apps/web/`. Nothing is built yet.

## Findings, confirmed or not
- **31B-F6: CONFIRMED (OBSERVED).** `components/CoachWorkspace.tsx`, `setBarrierReportHandled` (about :2279-2308). The `catch` (a lost reply) sets "It was not marked handled. Try again." / "The mark was not taken back. Try again." Nothing reads the list, so the screen can disagree with what was stored. A 2xx with an unreadable body also lands on "not done" (`.catch(() => ({}))` then `!payload.ok`).
- **31B-F8: CONFIRMED (OBSERVED).** `loadBarrierReports` (:1583) runs once in the mount effect (:1896) and on Refresh. The escalations (:2278), shared notes (:1645), readiness (:2020) and pain reports (:1222) all re-read on `COACH_TILES_REFRESH_MS` through `useRereadOnReturn`. The needs-you count (:3115) reads `barrierReports`, so it stays stale until Refresh.
- No ruling in `docs/current/OWNER_DECISIONS.md` covers or blocks either (searched: barrier, handled, take back, needs-you, refresh).

## Fix
- **F6:** a lost reply (fetch throws, or a 2xx whose body cannot be read) says "Not known whether it was marked handled. Reading the list again." (take-back: "Not known whether the mark was taken back. ..."), then reads the list again. The list read clears per-row errors on success, so the line is set again after the read, and stays until the next action or read that shows the row's state. A refusal with a readable answer keeps today's words. If the re-read also fails, the existing list-error line shows as it does now. No new warning beyond this sentence, which the brief names.
- **F8:** `loadBarrierReports` takes an optional `AbortSignal`, as `loadSharedSessionNotes` does: a background read does not flash "checking", and only the newest read paints (existing sequence guard kept, plus `signal.aborted`). It is registered with `useRereadOnReturn(loadBarrierReports, { everyMs: COACH_TILES_REFRESH_MS })`, which also runs on mount, so the call in the mount effect is removed. Refresh and the retry button still call it with no signal (foreground read, unchanged). A failed read still says it could not be read and never "no reports", as today.

## Allowlist (exact)
- `components/CoachWorkspace.tsx`
- `components/coachWorkspaceBarrierHandled.test.tsx` (F6 cases)
- `components/coachWorkspaceReread.test.tsx` (F8 case)

## Named test and control
- `npx jest components/coachWorkspaceBarrierHandled components/coachWorkspaceReread components/coachWorkspaceBarrierAdult components/coachWorkspaceFailedReads`
- Cases: (F6) a thrown fetch on Mark handled then Take back says "Not known", and the list is fetched again, and a row the server shows handled reads handled; (F6) refusal words unchanged; (F8) with fake timers, after one interval a second GET of barrier-reports happens and a report handled elsewhere leaves the open count, with no "checking" flash.
- Negative control: the same cases run against origin/main's `CoachWorkspace.tsx` and must fail.

## Size
About 50 changed lines outside tests. MIGRATIONS: NONE. No role, gate, reader, consent rule or audit row changes; the same GETs and POST, same roles.

## Roles and organizations
The re-read uses the existing coach barrier-reports GET, which already scopes to the coach's organization and athletes. The timer adds reads by the same coach on the same route; it adds no reader and returns nothing new.

## PR b (after PR a merges, own plan and branch)
- **31D-F1: CONFIRMED (OBSERVED).** `src/server/pilot/progressionSuggestions.ts:306` passes `row.most_recent_competition_date` (the bout day) to `silencedByDate`, so a loss typed after the gap closed, with a bout date on or before the close day, stays silenced. Fix: `getCompetitionLosses` (:495-516) also returns the day the loss was entered, and rule 5 compares that. The only column is `external_competition_entries.updated_at`, which `externalCompetition.ts:278` sets when the result is recorded; it also moves on any later edit of the entry, which can bring the suggestion back once after an edit. I will say so in PR b. Needs a pg test, which cannot run in this container.
- **27C-F3: CONFIRMED (OBSERVED).** `CoachAttemptRecovery.tsx:84,89` and `CoachMissToMake.tsx:181` say "newest 50" after Show older. Fix: give the count read, as `CoachBeyondBest.tsx:105-118` does. The same wording in `app/coach/attempt-log/page.tsx` is not touched unless it says it.
