# ATHWORK-1 PR a plan (read-only; nothing built)

Lines checked at origin/main a69b544 (main moved from fb5bbcdd; none of the three hunks changed). Labels: OBSERVED = read in code.

## Findings
1. **22B-F6 (= 3B-F11 = 18I-F6) CONFIRMED (OBSERVED).** `apps/web/components/AthleteWorkspace.tsx:2414` returns early if any goal is saving; `:4330` disables only the saving goal's select. A change to goal B while goal A saves is dropped with no message.
   Fix: one control rule, never dropped: while any goal progress save runs, every goal's progress select is disabled (`disabled={savingGoalProgressId !== null}`). The early return stays as the second guard. No queue (a queue would reorder writes of a whole-goal record that `goals/update` overwrites).
2. **21B-F1 CONFIRMED (OBSERVED).** `AthleteWorkspace.tsx:1849` calls `goals/list` with no `smart_only` and no paging; `app/api/pilot/goals/list/route.ts:25` default limit 200 counts own-words rows too, so an older SMART goal can fall off.
   Fix: the loader reads the SMART goals with `smart_only=1` in pages of 200 (`limit=200&offset=N`) until a page is short, so none drops. The route gets one new optional `offset` parameter (non-negative integer, else 400), passed to `getGoalsByAthlete`'s existing `page.offset`. The existing all-goals read stays only for the own-words counts (home "Active Goals" and the empty-board check); it is not used for SMART cards. `smart_only` already exists on the route; the roles (`requireRole`), `assertActorCanAccessAthlete`, `readsFullGoals` and the family projection are untouched. A page read that fails is a failed load (existing error and Try again), never a short list.
3. **3B-F3 CONFIRMED (OBSERVED).** `AthleteWorkspace.tsx:1970-1973` runs `loadAssignedWork` once; "Try again" (`:4044`) shows only after a failure.
   Fix: `useRereadOnReturn` (components/useRereadOnReturn.ts) drives the read: it runs on mount, on return to the tab, and on focus. The loader takes the hook's `AbortSignal`, checks `signal.aborted` after each await, and a return re-read does not flash the loading state over work already shown. The failure behaviour (list cleared, error shown) is kept. Same URL, same route, same role rule.

## Allowlist
- `apps/web/components/AthleteWorkspace.tsx` (goals hunk ~1849-1890, assigned-work hunk ~1923-1973, `handleUpdateGoalProgress` ~2414, goal select ~4330 only)
- `apps/web/app/api/pilot/goals/list/route.ts` (`offset` only) and `route.test.ts`
- new `apps/web/components/athleteWorkspaceGoalsWork.test.tsx` (jsdom)

Not touched: CAPS-1's sessions hunk, other lanes' files, any role, gate, reader, consent rule or audit row. No migration. No new warning text. No AI.

## Named test (pass/fail)
`cd apps/web && npx jest components/athleteWorkspaceGoalsWork.test.tsx app/api/pilot/goals/list/route.test.ts`
Cases: (a) while goal A saves, goal B's select is disabled; (b) 250 SMART goals plus own-words rows: all SMART goals draw, the read uses `smart_only=1` and `offset`; (c) a new assigned item appears after a `visibilitychange` return; (d) route: `offset` passed through, bad `offset` is 400, roles unchanged.
Negative control: the same cases run against origin/main's source and must fail.

## Size
One PR, about 150 changed lines outside tests (under 400). Split not needed.

## Questions
None. Checked, not answered in: OWNER_DECISIONS.md (goals entries OD-2026-10-17-003/005, 10-12-011, 10-09-004 do not touch these controls or the read volume), CLOUD_LANE_RULES.md.
