# ASSESS-1 PR a plan: a result with no method is shown, never compared (22E-F4)

Read-only plan. No code changes in this PR until "OVERWATCH: GO".

## Finding, checked at origin/main fb5bbcd
- **22E-F4: CONFIRMED (OBSERVED).** The brief's path is stale: the compare is `apps/web/src/lib/timedTestChange.ts`, not `src/server/pilot/`.
  - `timedTestChange.ts:55` compares `previous.timing.method !== reading.timing.method`. Two results whose method is missing (undefined, null or empty) are equal under `!==`, so they fall through to `less`/`more`/`same` (lines 61-66) and a change is shown.
  - One missing and one present already gives `different_method`, but with `previous_method` empty, and the screen (`components/AthleticismTestsPanel.tsx:143-144`) prints "taken another way ()".
- The only caller is `AthleticismTestsPanel.tsx:8`.

## Note outside the allowlist (retestTraining.ts, read only)
`retestTraining.ts:121-122` says a missing method is not compared, but `earlier.method !== later.method` is `null !== null` = false, so two null methods are compared there too (`method` is `string | null`, lines 46, 183, 191). I will not touch it. Question for Overwatch below.

## Fix
- `timedTestChange.ts`: a method is "present" only if it is a non-empty string after trim. If either result in a pair is not present, the line gets a new change kind `no_method` (previous_on) and no amount; otherwise the existing same-method rule is unchanged.
- Screen: one wording branch for `no_method`: "Not compared with <day>: the way a time was taken is not recorded." Also guards the `different_method` text so it never prints empty parentheses.
- No new warning, no AI, no change to who reads results, no role/gate change, no migration.

## File allowlist
- `apps/web/src/lib/timedTestChange.ts`, `timedTestChange.test.ts`
- `apps/web/components/AthleticismTestsPanel.tsx` (wording branch only)
- `apps/web/src/server/pilot/retestTraining.ts`: read only.

## Test and negative control
- Named test: `cd apps/web && npx jest src/lib/timedTestChange.test.ts` (new cases: both missing, one missing either way, whitespace-only, same method still compared, different method unchanged).
- Negative control: the same new cases run against origin/main's `timedTestChange.ts` and must fail; result recorded in the PR.

## Size
About 30 changed lines outside tests.

## Question
QUESTION FOR App Overwatch: retestTraining.ts:122 compares two null methods despite its comment. Fix in a separate ASSESS-1 PR b (recommended), or leave?
Checked, not answered in: docs/current/OWNER_DECISIONS.md (no ruling on missing method), CLOUD_LANE_RULES.md.

MIGRATIONS: NONE
