# RESTRICT-1 plan (PR a, read-only until "OVERWATCH: GO")

Lane RESTRICT-1 (fix, plan first). Brief: App Overwatch, 2026-12-11, from REVIEW-3P round 29 (TOP-OPEN-2026-12-11.md; findings quoted in the brief). Checked at origin/main `1e1478a` (2026-12-12). Labels: OBSERVED = read in code at that commit.

## Rulings checked first
- **OD-2026-10-08-006** (the brief's gate for 18B-F1). Ruling 5 (A-Q19): "build one per-athlete 'cleared tonight' answer". It does **not** rule that the answer speaks only of holds; the "two rules main already has" wording is the module header's (`clearedTonight.ts:33-41`), written before P22 restrictions existed. **No CONFLICT.**
- OD-2026-11-10-002 (+ OW25-04 B / OW25-11 B): a USA Boxing restriction refuses only `controlled_sparring` / `open_sparring`; below sparring saves.
- OD-2026-11-17-009 ruling 5 (OW25-38 A): an in-force restriction carries the Restricted mark (▲ + word), never the medical-stop (`--locked`) mark.
- OW25-06 A: member/parent see only on file, minimum end date, release needed.
- OD-2026-10-06-024 ruling 1 ("Warn only, both places"): check-in warns, blocks nothing. The restriction line at check-in follows the same rule: a note after the mark is stored, never able to fail it.
- OD-2026-11-23-002 (DR-25): the coach's pain list has a "Reviewed" action.

## Findings at origin/main (all CONFIRMED, none already fixed)
- **18B-F1** (OBSERVED)
  - `src/server/pilot/clearedTonight.ts:33-41, 211-222`: the answer is built from the hold and the medical-clearance record only; `getOrganizationClearedTonight` (`:313-350`) never reads `pilot_medical_restrictions`. An athlete under an in-force P22 restriction with no hold and a current clearance reads `cleared`.
  - `app/api/pilot/scheduler/route.ts:1670-1688` (single check-in) and `:1762-1785` (bulk): the response carries `hold_warning(s)` only.
  - Screens that show these: `app/admin/waiver-status/page.tsx:34-70, 160-200` (Cleared Tonight) and `app/schedule/page.tsx:850-910` (class check-in). **Neither is on the brief's allowlist** (question Q1 below).
- **4D-F6** (OBSERVED): `components/MedicalRestrictionsPanel.tsx:71-75, 503-508` shows `row.state`, which the route computed once at read time (`app/api/pilot/coach/medical-restrictions/route.ts:119-121`, `restrictionState(row, today)`). A panel left open across the start date keeps "Starts later" and no Restricted mark (the same staleness hits in_force -> release_needed at the minimum end date).
- **20B-F3** (OBSERVED): `components/CoachWorkspace.tsx:2952` counts `painReports.length`, and the floor pager loop `:2837` queues every report; each report carries `reviewed` (`usePainReports.ts:65-66`), never consulted. A reviewed report still counts and still pages.
- **20G-F4** (OBSERVED): `components/AthleteWorkspace.tsx:3444, 3449, 3473` mount `TrainingHoldBanner` and `MedicalRestrictionNotice` side by side, each reading on its own. With an all-training hold the banner says "Training is paused for you right now" (`TrainingHoldBanner.tsx:49`) and the notice says "Training below sparring is fine." (`MedicalRestrictionNotice.tsx:88`).

## Fix per finding
- **4D-F6**: the panel derives each row's state itself from the row's own dates and the current gym day (`gymDayIso`, `src/lib/gymTime.ts:182`), with a local copy of `restrictionState` (pure, no server import) and a re-derive on a one-minute tick and on window focus. The server's `state` is still validated as today. A test holds the panel copy to the server's `restrictionState` on the same cases. No route change.
- **20B-F3**: Needs You's pain count and the floor pager use the reports with `reviewed === null` only. The Pain reports panel itself still lists reviewed ones (as DR-25 built it). A read whose rows could not all be drawn stays "error"; a truncated read stays a floor.
- **20G-F4**: one clear message. `TrainingHoldBanner` reports its read (hold scope / none / unread) to its parent through an optional callback; `AthleteWorkspace` passes that to `MedicalRestrictionNotice` as an optional `hold` prop. While any hold is active, or the hold could not be read, the notice drops "Training below sparring is fine." and keeps "No sparring until …" with the Restricted mark; the hold banner speaks for everything else. No new words, no new warning. The guardian's Safety page (`MedicalRestrictionStatement` without the prop) is unchanged.
- **18B-F1** (PR b, after PR a merges, own plan and GO):
  - `clearedTonight.ts`: read each athlete's restriction on the gym day through `findBlockingMedicalRestriction` (`medicalRestrictions.ts:494`), reported as `restriction: { minimum_end_date, release_needed } | null | 'unavailable'` (the OW25-06 A fields; never source, LOC, note, incident). An unread restriction makes the answer `unavailable` unless something else already says `not_cleared` (the module's existing rule). How an in-force restriction moves the answer is Q2.
  - scheduler route: single and bulk check-in add `restriction_note(s)` beside `hold_warning(s)`, staff only, read after the mark is stored, never able to fail it; `restriction_notes_unreadable` on a failed read, as holds do.
  - screens: the waiver-status page and the schedule page draw the line, with the Restricted mark (Q1).

Unchanged: who reads or writes restrictions, holds, pain reports; every role, gate and audit row; check-in still blocks nothing. No new warnings. No AI.

## PR split and size
- **PR a** (this PR after GO): 4D-F6, 20B-F3, 20G-F4. About 120-170 changed lines outside tests.
- **PR b**: 18B-F1. About 200-300 changed lines outside tests if Q1 adds the two screens.

## File allowlist
- PR a: `components/MedicalRestrictionsPanel.tsx`; `components/CoachWorkspace.tsx` (pain count `:2945-2956` and pager pain loop `:2837-2860` only); `components/AthleteWorkspace.tsx` (the two mounts `:3440-3450` and `:3473`, plus one state line); `components/MedicalRestrictionNotice.tsx`; `components/TrainingHoldBanner.tsx`. Tests: `components/MedicalRestrictionsPanel.test.tsx`, `components/MedicalRestrictionNotice.test.tsx`, `components/trainingHoldBanner.test.tsx`, new `components/coachNeedsYouPainReviewed.test.tsx`.
- PR b: `src/server/pilot/clearedTonight.ts`, `app/api/pilot/scheduler/route.ts` (check-in actions `:1660-1790` only), and per Q1 `app/admin/waiver-status/page.tsx`, `app/schedule/page.tsx`; tests `clearedTonight.test.ts`, `scheduler/route.test.ts`, `admin/waiver-status/page.test.tsx`.

## Shared files (by hunk)
- `CoachWorkspace.tsx`: #2652 (AUTOCLOSE-1) and #2663 (SESSNOTE-1, not in the brief's list; its hunk at old `:2887` is the shared-notes loop, next to but not in the pain loop). `AthleteWorkspace.tsx`: #2652, #2639, #2631, #2663; none touches `:3440-3475`.
- `scheduler/route.ts` and `app/schedule/page.tsx`: #2597 (SCHED-1); its hunks end before `:1550` (route) and sit at `:483, 1036, 1162, 2020-2029` (page); PR b's are at `:1660-1790` and `:850-910`.
- Per the brief: QUESTION FOR App Overwatch below before editing a shared file; origin/main merged in before READY.

## Named tests
- PR a: `npx jest components/MedicalRestrictionsPanel.test.tsx components/MedicalRestrictionNotice.test.tsx components/trainingHoldBanner.test.tsx components/coachNeedsYouPainReviewed.test.tsx`. Cases: a not_started row turns in_force (with mark) when the gym day reaches start_date with the panel open; in_force -> release_needed past the end date; a reviewed report leaves the count and the pager, an unreviewed one stays; all-training hold + restriction shows no "Training below sparring is fine."; no hold keeps it; unread hold drops it.
- PR b: `npx jest src/server/pilot/clearedTonight.test.ts app/api/pilot/scheduler/route.test.ts`.
- Negative control: the same new cases run against origin/main's source, recorded failing.
