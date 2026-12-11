# INTERV-1 PR a plan (read-only; no code in this PR)

Re-checked at origin/main 322eeff (the review lane's 3cd90091 is an ancestor). OBSERVED = read in code. Paths under apps/web. No file another open lane holds is touched. `OWNER_DECISIONS.md` searched for intervention, evidence, protocol, run and close: no ruling covers these fixes.

## Findings at origin/main

| Finding | Confirmed? | Where (OBSERVED) |
|---|---|---|
| 25B-F1 v1 protocol fields unreadable | YES | `app/coach/intervention-protocols/page.tsx:336-375` lists problem, hypothesis, expected, exposure, contradicting only; description, task context, alternative explanations and evaluation plan are loaded (`:31-37`) but never shown. "Compare versions" appears only when `version > 1` (`:358`), and the compare panel (`components/InterventionComparePanel.tsx:90-100`) is the only other place they show. |
| 25B-F2 run picker offers other athletes' protocols | YES | `intervention-executions/page.tsx:186` keeps every active protocol; `:433-436` lists them all whatever athlete is chosen; the server returns not-found for another athlete's (`src/server/pilot/interventionExecutions.ts:240-241`). |
| 25B-F3 start sends no request key | YES | `intervention-executions/page.tsx:213` body is only athlete and protocol; the route reads `request_key` (`app/api/pilot/coach/intervention-executions/route.ts:123`) and the server replays a repeat (`interventionExecutions.ts:225-229`). |
| 25B-F4 saved close shown as failure | YES | `handleClose` (`page.tsx:~348-352`) runs `await reload()` inside the same try as the save, so a failed re-read shows "Failed" and leaves the run "in progress"; a second close is refused as `recordChanged()` (`interventionExecutions.ts:361-369`, `:420`). The correct path already handles this (`:~315-322`, NOT_REFRESHED); close does not. |
| 25B-F7 every inadmissible row says "no accepted proposal" | YES | `intervention-review/page.tsx:375-380` has one fixed string; `interventionEvidence.ts:437-444` returns only a boolean. |
| 25B-F5 evidence by raw id, review shows id | YES | `intervention-review/page.tsx:238-246` rejects empty id; `:372-383` prints `source_kind source_id`; `:478-480` is the typed-id field; `interventionEvidence.ts:119-125` checks existence only. No athlete-scoped list of readiness, assessment, attempt, film-study or activity records exists under `app/api/pilot/coach/` for this (only `training-attempts`). |

None is already fixed.

## PR split

**PR a (this lane's first build): F1, F2, F3, F4, F7. About 170 changed lines outside tests.**
**PR b (own plan, own GO, after a merges): F5.** Needs a read that lists one athlete's eligible records; see the question below.

## Fix per finding (PR a)

- **F1** In the protocol list, show Intervention, Task context, Alternative explanations and Evaluation plan on every protocol, each with "not written" when blank (same wording as the compare panel's `shown`). No new fetch; the fields are already in the list row. Compare panel unchanged.
- **F2** Filter the picker to `athlete_id === null || athlete_id === chosen athlete` (org-general plus that athlete's). Changing the athlete clears a chosen protocol that no longer fits. Server unchanged.
- **F3** Keep a `request_key` (random UUID) in a ref from the first start click, send it, and keep it while the start is unconfirmed (same athlete and protocol; a network error or failed re-read retries with the same key). Clear it only when the start is confirmed by the response, or the athlete or protocol changes. The server already replays a key. Route unchanged.
- **F4** Close: take the saved run from the PATCH response and show it as closed at once (as the correct path does); a failed re-read says "Saved. The screen could not refresh." with a Retry button that re-reads. A close refused as "changed since you opened it" re-reads; if the run is now closed it says "This run is already closed" (not an error). No server change, so the audit row and who-may-close rule are unchanged.
- **F7** `listEvidence` adds `inadmissible_reason` (`film_study_not_accepted`, `film_study_missing`, `readiness_not_validated`, `readiness_value_out_of_range`, `readiness_missing`, or null), computed from the same joined columns and the same predicates. `source_admissible` stays exactly as computed. The review page prints a plain sentence per reason. Review GET keeps its roles and filters; one new field in each link.

## File allowlist (PR a)
`app/coach/intervention-protocols/page.tsx`, `app/coach/intervention-executions/page.tsx`, `app/coach/intervention-review/page.tsx`, `src/server/pilot/interventionEvidence.ts`, and their tests (`page.test.tsx` x3, `interventionEvidence.test.ts`). Not touched: `interventionExecutions.ts`, routes, `InterventionComparePanel.tsx`, any role, gate, reader or audit line.

## Named test (PR a)
`npx vitest run app/coach/intervention-protocols/page.test.tsx app/coach/intervention-executions/page.test.tsx app/coach/intervention-review/page.test.tsx src/server/pilot/interventionEvidence.test.ts`
Negative control: the same new cases run against origin/main's source and must fail (recorded in the PR).

## Rules that stay
Who may run, close or review is unchanged. Nothing scores, ranks or picks a side. No new warnings. No AI. No migration (`MIGRATIONS: NONE`).

## PR b outline (F5)
The coach picks from a list of this athlete's eligible records (type, date, value as recorded); the review shows that value; typed id stays as a fallback. The review GET would add `source_summary` per link (type, date, value) from the existing joins. The picker list needs a new athlete-scoped read.

## QUESTION FOR App Overwatch (for PR b, not blocking PR a)
Is a new read allowed for the picker: (A, recommended) one new action on the existing intervention-review GET, `?eligible_for=<execution_id>`, same roles and athlete-access check as that route, returning at most 50 records per kind; (B) a new route under `app/api/pilot/coach/`; (C) no list, show the value after linking only.
Checked, not answered in: OWNER_DECISIONS.md, CLOUD_LANE_RULES.md, this brief.
