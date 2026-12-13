# SMALLFIX-1 plan (wave 3b, read at origin/main 721ae84b)

Read-only plan. Nothing is built before "OVERWATCH: GO". Paths are under `apps/web`.
Findings come from review round 32; each is re-read at main below. Labels: OBSERVED = read in code.

## Confirmed at main

| Finding | Status | What main does (OBSERVED) |
|---|---|---|
| 32D-F1 | CONFIRMED | `app/coach/drills/page.tsx:1690-1695` confirm text says nothing about class plans. `src/server/pilot/sessionScriptAuthoring.ts:545-557` only refuses NEW use of a non-current drill; plan blocks keep their `drill_id`. `app/coach/session-scripts/page.tsx:892-933` draws blocks with no drill state. |
| 32D-F2 | CONFIRMED | `app/coach/assessments/page.tsx:495-502` offers an imported result only if `i.protocol_version === r.protocol_version`. The server refuses it too: `app/api/pilot/data-collection-requests/route.ts:204-211` (TESTREC-1 D11). |
| 32A-F3 | CONFIRMED | `components/AthleteWorkspace.tsx` `checkOutHold` (:1537) holds once per session id; a second press ends and clears the note. Not built until #2720 (ATHWS-1, open, edits this file) merges. |
| 32B-F5 | CONFIRMED | `components/CoachWorkspace.tsx:1613-1619`: any failed read sets the error and does `setBarrierReports([])`. `MedicalRestrictionsPanel.tsx:197,548-550` is the pattern (`staleSince`, "as last read on ..."). |
| 32D-F3 | CONFIRMED | `seed-data/drill-library/seed_drill_library.csv` row `drl_f9bd51a246ea63`: `target_behavior` ("rising through the target") and `what_good_looks_like` ("rising through the target"); `standard_setup` says "no partner and no target". |

None is already fixed or already ruled in OWNER_DECISIONS (searched for the drill, TESTREC and plan-withdrawal wording).

## Fix per finding

- **32D-F1.** (a) Add one sentence to the confirm box: class plans that already use the drill keep it and still run it. (b) Where a coach opens a plan (`app/coach/session-scripts/page.tsx` block list), mark a block whose drill is withdrawn with the word "withdrawn". The plan, its blocks and runs are unchanged. How the mark learns the drill state: the page already reads each linked drill (`useLinkedDrillText`); I will reuse that read if it returns the drill's active state. If it does not, the smallest change is one additive boolean on the block in the coach plan read (`projectSessionScriptDetailForReader` / `getSessionScriptWithDetail`). That is a reader change, so QUESTION below. A drill replaced by a newer version is not "withdrawn" and is not marked.
- **32D-F2.** Screen: for an imported test, offer results of any version of the same test for that athlete and show "version N" beside each. Server: `route.ts:204-211` must stop requiring the same version for an imported test (still the same protocol id and same athlete). This loosens a TESTREC-1 D11 plan rule (`docs/current/TESTREC1_PLAN.md:21`), not an owner decision; the brief rules it. No role or org check changes.
- **32A-F3.** Keep the hold keyed to session id AND the note text it held for; press again with changed text holds again. Pressing again with the same text ends as now. Built last, after #2720 merges.
- **32B-F5.** On a failed background read keep the list and truncated flag and show "The list could not be read again. This is the list as last read on <gym time>." (`formatGymDateTime`, `src/lib/gymTime.ts`). A first read that fails still shows the error and no list.
- **32D-F3.** Drop "through the target" from both seed cells (target_behavior and what_good_looks_like), keeping the rest. No load, no migration.

## Allowlist (about 150 changed lines outside tests)

`app/coach/drills/page.tsx`; `app/coach/session-scripts/page.tsx`; `app/coach/assessments/page.tsx`; `app/api/pilot/data-collection-requests/route.ts`; `components/AthleteWorkspace.tsx` (last); `components/CoachWorkspace.tsx`; `seed-data/drill-library/seed_drill_library.csv`; matching test files. If the reader flag is needed: `src/server/pilot/sessionScripts.ts` and `sessionScriptProjection.ts`.

## Tests

Named pass/fail test per finding, each also run against origin/main's source for a negative control: `app/coach/drills/page.test.tsx` (confirm text), `app/coach/session-scripts` page test (withdrawn mark), `app/coach/assessments/page.test.tsx` and a route test (version 2 result closes a version 1 request; another athlete's result still refused), an AthleteWorkspace test (second hold on changed text), a CoachWorkspace test (failed read keeps list), a seed test that the phrase is gone. 32D-F3 needs the drill-library seed test run too.

## Collisions

Open PR #2720 holds `components/AthleteWorkspace.tsx`; 32A-F3 waits. Other open PRs against the other files are checked again before push.

## Questions

QUESTION FOR App Overwatch: may 32D-F1 add one boolean to the coach plan read if the existing drill read cannot say a drill is withdrawn?
Options: (A, recommended) use the existing read if it carries the state, else add the boolean to the coach/admin plan read only; (B) show the mark only from the existing read and accept a missing mark when it cannot tell.
Checked, not answered in: the brief, CLOUD_LANE_RULES, OWNER_DECISIONS (plan/drill withdrawal), this plan.

QUESTION FOR App Overwatch: 32D-F2 needs the server's same-version check loosened for imported tests; confirm that is inside "no gate changes". Recommended: yes, it is a validation, not a role or organization check.
Checked, not answered in: the brief, OWNER_DECISIONS, TESTREC1_PLAN.md.
