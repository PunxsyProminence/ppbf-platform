# ASSESS-1 PR b plan: retest-training compare follows the same rule (22E-F4, second site)

Read-only plan. No code changes in this PR until "OVERWATCH: GO". PR a (#2599) merged; Overwatch ruled on #2599 (comment 7624777025) that this is fixed in PR b and `retestTraining.ts` joins the allowlist for PR b only.

## Finding, checked at origin/main cc8384a
- **CONFIRMED (OBSERVED).** `apps/web/src/server/pilot/retestTraining.ts:122`: `earlier.method !== later.method` with `method: string | null` (line 46; normalised with `|| null` at lines 183 and 191). Two timed or mobility results with no method are `null !== null` = false, so they are compared and a `more`/`less`/`same` is shown. The comment at line 121 says the opposite.
- Existing test `retestTraining.test.ts:58-65` pins only null vs `stopwatch`. No null vs null case.

## Fix
- `retestTraining.ts:122`: for timed and mobility, `not_compared` when either method is missing, or the two differ. Same-method pairs unchanged. Comment at 121 corrected. Reuses the existing `not_compared` kind, so no new type.
- Screen `RetestTrainingPanel.tsx:99-101` already prints "(no method recorded), so not compared" for a missing earlier method; left unchanged (not in the allowlist, wording is already neutral and accurate enough for a missing method).
- No new warning, no AI, no role/gate/reader change, no migration.

## File allowlist
- `apps/web/src/server/pilot/retestTraining.ts`, `retestTraining.test.ts`

## Test and negative control
- Named test: `cd apps/web && npx jest src/server/pilot/retestTraining.test.ts` (new cases: null vs null, empty/blank vs same, timed and mobility, later missing, same method still compared, shuttle unchanged).
- Negative control: the new cases run against origin/main's `retestTraining.ts` and must fail; recorded in the PR.

## Size
About 5 changed lines outside tests.

## Files held by other open lanes
None of the allowlist is in another open lane's list in the brief.

MIGRATIONS: NONE
