# REREAD-5 PR a plan: a first failed assessment read says so instead of hiding the tab (22E-F1)

Plan only. No source is changed in this PR until "OVERWATCH: GO".

## Finding, re-checked at origin/main a69b544 (OBSERVED)
Neither allowlisted source file has changed since fb5bbcdd (`git diff fb5bbcdd origin/main` is empty for both).

- 22E-F1 is **still open** (the REREAD-3 half is already fixed, so it is not repeated here).
  - `apps/web/components/AthleteAssessmentResults.tsx:70-72`: `failed()` sets `{ state: 'failed' }` when no read has succeeded yet.
  - `:123`: `athleteTabGroups` returns the unchanged groups unless `read.state === 'readable'`, so the tab is hidden for `failed`, with no line.
  - `:68` and `:106-109`: a read after a good one already keeps the tab and shows "could not be refreshed" (REREAD-3, left as is).
  - Refusals today: `:75` treats only 403 as `refused`. The route answers 401 (`requirePrincipal`), 403 (non-athlete role, minor, unknown age, no record, other athlete; `route.ts:61`) and 500 (`route.ts:202`). A 404 is not a route answer today (a missing route).

## Fix
All in `AthleteAssessmentResults.tsx`:
1. A refusal is 401, 403 or 404. It sets `refused` (tab hidden, as now). 401 and 404 used to be `failed`; they must move to `refused` first, or this fix would show the tab to someone the server refused.
2. A first read that fails (network error, 5xx, 200 with a malformed body, unreadable 2xx) now returns `{ state: 'readable', data: <empty>, neverRead: true }`. The tab is drawn, and the panel shows one line, "Your results could not be read just now.", instead of "Nothing recorded yet." and instead of the "refreshed" line. The next return re-reads (the hook already does that). A later success replaces it with real data; a later refusal (401/403/404) drops the tab.
3. The `failed` variant is removed from the type (nothing else sets it).

Why `readable` plus a flag and not a new `failed` branch: the tab body is chosen in `components/AthleteWorkspace.tsx:4372-4379` (`state === 'readable'`, else the "NOT BUILT YET" placeholder), which is not on the allowlist and is a shared file. A `failed` state would show the placeholder. The flag keeps this PR inside the allowlist. If Overwatch prefers the workspace branch, say so; that touches only the assessments hunk at `AthleteWorkspace.tsx:4372-4379`, and I will not edit it without a go.

## Unchanged
Who may read results (the route and its gate); minors and unknown ages still see no tab (they get 403); no new warning beyond "could not be read"; no AI; no route, role or gate change; the success and REREAD-3 paths.

## Allowlist
`apps/web/components/AthleteAssessmentResults.tsx`, `apps/web/components/AthleteAssessmentResults.test.tsx`, this plan doc. No migration. No open lane holds either file (`AthleteWorkspace.tsx` is not touched).

## Test (named) and negative control
`npx jest --runInBand components/AthleteAssessmentResults.test.tsx` (inside `apps/web`). New cases: a first 500 shows the tab and the "could not be read" line; a first network throw does the same; a first malformed 200 does the same; 401, 403 and 404 each hide the tab; a return after a first failure that succeeds shows the results and drops the line; a return after a first failure that is refused drops the tab. The existing case at test line 201 ("a failed first read hides the tab") asserts the old behaviour and is rewritten. Negative control: the same cases against origin/main's source.

## Size
About 40 changed lines outside tests. Under 400.

## Questions
None open. Checked, not answered in (and not needed): OWNER_DECISIONS.md (no ruling on a failed first read; the "times only", read-only and adult rules are unchanged), CLOUD_LANE_RULES.md.

## Next
PR b (6A-F1, the holds board) opens as its own draft PR with its own plan after this one merges. Direction for it, from the same re-check: `app/coach/sports-medicine/page.tsx:223-300` loads once on mount; `useRereadOnReturn` is not used there; the clearance timer (`:315-340`) covers only cleared or unavailable rows with an end time. Plan: re-read each idle row's hold on return through the shared hook, a late answer dropped if a write began on that row, a failed re-read leaves the row unavailable (the existing fail-closed state), and the post-write refusal re-read stays as is.
