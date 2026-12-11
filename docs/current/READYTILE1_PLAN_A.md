# READYTILE-1 PR a plan: a failed readiness refresh shows "Unavailable" and clears the stale mark (24E-F7, 19C-F3)

Read-only plan. No code changes in this PR until "OVERWATCH: GO".

## Findings, checked at origin/main a69b544 (main has moved since fb5bbcdd; all in `apps/web/components/CoachWorkspace.tsx`)
- **24E-F7: CONFIRMED (OBSERVED).**
  - `applyReadinessBoard` (1865-1876): the error branch clears `checkedInToday` and sets `readinessFeedState` to `'error'` but leaves `contextualReadiness` (1227) from the earlier good read. The re-read path (1990-2000 area, `rereadReadiness`) also sets every athlete UNKNOWN.
  - `readinessTrackingAvailable` (1396-1397) is true while `contextualReadiness.length > 0`, so the tile takes the count branch (3300): it shows `redReadinessCount + yellowReadinessCount` = **0** and "N not tracked", never reaching the "Unavailable" branch (3332-3335). That contradicts the comment at 1871-1872.
  - The first-load roster failure (`loadAthletes` catch, 1998-2010) has the same gap: it clears `checkedInToday` and sets the error state, not `contextualReadiness`.
- **19C-F3: CONFIRMED (OBSERVED).** Same cause: nothing clears `contextualReadiness` on failure, so line 3011 (`unvalidatedReading: contextualReadiness.some(...)`) keeps feeding `CoachFloorFocus` (marks at CoachFloorFocus.tsx:166, 287, 291) a "Not validated" mark from the old read.
- Neither is already fixed at origin/main.

## Fix
1. `applyReadinessBoard` error branch: `setContextualReadiness([])`.
2. `loadAthletes` catch: `setContextualReadiness([])`.
3. `readinessTrackingAvailable`: wrapped as `readinessFeedState !== 'error' && (...)`, so a failed read can never take the count branch whatever state is left.
A later good read sets `contextualReadiness` again (the `'ok'` branch), which restores the mark and the count. No new wording: the existing "Unavailable" text is used. Roster marks: cleared (not kept as "not current").
Unchanged: who sees readiness, every role/gate, no new warning, no AI, no migration.

## File allowlist
- `apps/web/components/CoachWorkspace.tsx` (readiness hunk only: state at 1227 area, 1396, 1865-1876, 1998-2010)
- `apps/web/components/coachWorkspaceReadinessFailedRefresh.test.tsx` (new)
- Overlap: #2602 (COACHNEED-1) is the only open PR touching CoachWorkspace.tsx; its hunks (544, 1178, 1527, 2805+) do not overlap these lines. Merge origin/main in before READY.

## Test and negative control
- Named test: `cd apps/web && npx jest components/coachWorkspaceReadinessFailedRefresh.test.tsx` (good read shows the count and mark; failed re-read shows "Unavailable", no count, mark cleared; a later good read restores both). Also re-run `coachWorkspaceReread`, `coachWorkspaceFailedReads`, `coachHomeLayout` tests.
- Negative control: the same test run against origin/main's CoachWorkspace.tsx must fail; result recorded in the PR.

## Size
About 10 changed lines outside tests; one PR.

## Rulings
Checked, not answered in (nothing blocks the work; no CONFLICT): docs/current/OWNER_DECISIONS.md (no ruling on a failed readiness read beyond the AGENT_KERNEL floor "an unknown value never looks complete or zero"), CLOUD_LANE_RULES.md.
