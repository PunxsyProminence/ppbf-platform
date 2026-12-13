# PROGNUM-1 plan: progress numbers that agree (App Overwatch wave 3, 2026-12-13)

Plan only. Nothing is built until `OVERWATCH: GO`. All paths under `apps/web`. Checked against origin/main at 721ae84.

## Findings, re-checked at main

### 6F-F4: "Why?" shows today's numbers, not the filed ones. CONFIRMED
`getGapJustifications` (`src/server/pilot/progressionSuggestions.ts:1003-1019`) reads today's rollup (`getPerformanceRollup`) and `buildGapJustifications` (`:974-994`) returns those. The numbers the gap was filed on are stored in `pilot.progression_gaps.detection_data` (the suggestion's `evidence`, written at confirm; `:209-244`) and the gap's `created_at`. `getAthleteGapDetectionSources` (`src/server/pilot/progression.ts:915-933`) selects only `gap_id, detected_from`.

Ruling that bounds the fix: OD-2026-10-08-003 R4, "Family wording, no numbers": athletes and parents get one sentence, staff keep the numbers. The route (`app/api/pilot/progression/gap-justification/route.ts:44`) already projects family readers through `familyGapJustifications`, which reads only `rule`. The new fields are staff-only and that projection is not touched.

**Fix.**
- `getAthleteGapDetectionSources` also selects `detection_data` and `created_at`.
- `GapJustification` gains `filed: Partial<Record<field, number|null>>` and `filed_at: string|null`. `filed` holds only fields that are in the rule's existing allowlist (`RULE_JUSTIFICATION_FIELDS`) AND present as numbers in `detection_data`; anything else is dropped. Today's `fields` stays as is.
- Coach screen (`app/coach/progression-intelligence/page.tsx:1584-1610`): "Filed on <date, through `src/lib/gymTime.ts`>" with the filed numbers, then "Today" with today's numbers, each labelled. Fields with no filed value show only under Today. A gap with no filed numbers says "no filed numbers kept" beside today's.
- Existing classes only. No new warning, no message, no role change.

### 19E-F2: Then and Now counts all sessions, the card counts completed ones. CONFIRMED
`components/ThenAndNow.tsx:107` sets `setSessionCount((payload.items ?? []).length)` (every row, booked or not, capped at the route's 200 default limit, `app/api/pilot/sessions/list/route.ts:22`). `components/TrainingCard.tsx:146,174` counts `completed_flag` and prefers the server's `summary.completedCount`.

**Fix.** ThenAndNow asks `sessions/list?...&summary=1` (the opt-in CAPS-1 already added, same athlete/org check) and shows `summary.completed_count`; if no summary comes back it counts rows with `completed_flag`. Label becomes "completed sessions on the card". `firstSession` is untouched (the card's own first date also comes from every row).

### 4C-F4 and 4C-F5: panels keep old reads after link/unlink. CONFIRMED
`linkSession`/`unlinkSession` (`app/coach/development-blocks/page.tsx:903-962`) re-read only `loadSessionsForBlock`. The outcomes read (`loadOutcomesForBlock`, `:734`) is used by the Objectives panel; the plan-vs-actual read (`loadReviewForBlock`, `:~750`) is not re-run. Unlinking leaves the session's outcomes and an old "Plan vs actual" count standing. Also, none of these loaders is guarded against an older read landing after a newer one.

**Fix.**
- After a successful link/unlink, and after a lost reply, also call `loadOutcomesForBlock` and `loadReviewForBlock` for that block.
- Each of `loadSessionsForBlock`, `loadOutcomesForBlock`, `loadReviewForBlock` gets a per-block request counter (a ref); a response paints (data and state) only if it is still the newest request for that block. A failed read of an older request is ignored; a failed newest read says it could not be read, as today.

## Files (allowlist)
- `src/server/pilot/progression.ts` (select two columns only)
- `src/server/pilot/progressionSuggestions.ts`
- `app/coach/progression-intelligence/page.tsx`
- `components/ThenAndNow.tsx`
- `app/coach/development-blocks/page.tsx`
- Tests: `src/server/pilot/progressionSuggestions.test.ts`, `app/coach/progression-intelligence/page.test.tsx`, `components/thenAndNow.test.tsx`, a new `app/coach/development-blocks/linkReads.test.tsx` if no existing file fits.
- Not touched: `app/api/pilot/progression/gap-justification/route.ts` (no permission line changes; family projection unchanged), `TrainingCard.tsx` (it already counts completed; the brief's "say so" is met by Then and Now's new label and the card's existing "sessions logged").

## Size
About 170 changed lines outside tests (server 25, coach "Why?" 45, ThenAndNow 20, development-blocks 80). One PR.

## Tests (named, with negative control)
One pass/fail suite `PROGNUM-1`, spread over the three test files above:
1. Filed numbers and date show with today's labelled apart; a rule with no filed value shows no filed line.
2. Family reader response contains no `filed`, `fields`, `rule` (stays sentence only).
3. Then and Now shows the completed count from the summary, and from rows when no summary; booked sessions are not counted.
4. Unlink re-reads outcomes and review; a slow older read resolving after a newer one does not paint.
Negative control: the same cases run against origin/main's source and fail; recorded in the PR.

## Questions
None. Migration: none; `detection_data` and `created_at` already exist.

## Collisions
Open PRs checked 2026-12-13 (#2716, #2479, #2408, #2364, five dependabot bumps): none lists any allowlisted file.
