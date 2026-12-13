# COACHHOME-1 PR b plan: a late-typed loss brings the suggestion back; the real count after Show older (31D-F1, 27C-F3)

Read at origin/main `6cd0b926`. Paths under `apps/web/`. Nothing is built. No file in common with PR a (#2702, `CoachWorkspace.tsx` and its tests).

## 31D-F1: CONFIRMED (OBSERVED)
`src/server/pilot/progressionSuggestions.ts:306` calls `silencedByDate(athlete, 'technique', row.most_recent_competition_date)`. That day is the bout day. `closedBefore` (:156-159) silences when the evidence day is on or before the day the technique gap was closed. A loss typed after the close, for a bout on or before it, is silenced for good.

## What moves `updated_at` on `pilot.external_competition_entries` (OBSERVED, `externalCompetition.ts`)
1. Recording or correcting a result or lesson (`:277-278`), including editing the lesson of a loss already recorded.
2. Withdrawing an entry (`:319-320`). A withdrawn entry keeps its `result`, and `getCompetitionLosses` (`progressionSuggestions.ts:495-516`) has no status filter, so a withdrawn lost entry is still counted. That is a separate finding, not in this PR; I will name it to Overwatch and not change it.
3. Re-entering a withdrawn entry (`:231-236`); it clears the result and note, so it is not a loss until a result is typed again.
4. The creation default. There is no trigger or other writer (searched `infra/azure/*.sql` and `src/`).

So with `updated_at` as the entered day, a lesson edit or a withdrawal of an old loss, after a gap was closed, brings a closed suggestion back once. The coach closes it again and it is quiet again, so it cannot repeat without a new edit each time. It is not "over and over", but it is not strictly "the day the loss was entered" either.

## QUESTION FOR App Overwatch: which day marks "entered"?
- **A: use `updated_at`, no migration (Recommended for size).** Rule 5 compares the day the entry last changed. Cost: item 1 and 2 above can bring a closed suggestion back once. MIGRATIONS: NONE. About 15 changed lines outside tests (query adds the day; rule 5 uses it; fallback to the bout day when absent).
- **B: add `result_recorded_at` (a migration).** Set only when a result is first recorded or the result value changes, not on a lesson edit or a withdrawal; back-filled from `updated_at`. Exact, and an unrelated edit cannot bring it back. Cost: a migration with its runner and `pilot:apply-*` registration, a pg test that I cannot run in this container, and the recording write changes. About 80 lines plus the migration.
- **C: A now, B later if edits prove to matter.**

Checked, not answered in: OWNER_DECISIONS (competition, loss, suggestion, gap), the brief, Overwatch's comments on #2702, `docs/research/` not searched beyond the progression suggestion files. Plain English: a loss typed late should bring the suggestion back once; the only question is whether editing an old loss's lesson may also bring it back.

## 27C-F3: CONFIRMED (OBSERVED)
`components/CoachAttemptRecovery.tsx:84,89` and `components/CoachMissToMake.tsx:181` say "newest 50" even after Show older (the page holds more rows, `app/coach/attempt-log/page.tsx` passes all `attempts`). Fix: say the count read, as `CoachBeyondBest.tsx:105-118` does ("the N attempts read for this athlete"); the same words in all three. Neither component gets a new prop: they already receive `attempts`.

## Allowlist (exact)
- `src/server/pilot/progressionSuggestions.ts` and `progressionSuggestions.test.ts`
- `components/CoachAttemptRecovery.tsx`, `components/CoachMissToMake.tsx` and their tests (`coachAttemptRecovery.test.tsx`, `CoachMissToMake.test.tsx`)
- Option B only: the new migration, its runner and registrations, a pg test.

## Named test and control
- `npx jest src/server/pilot/progressionSuggestions components/coachAttemptRecovery components/CoachMissToMake`.
- Cases: a loss with bout day on or before the close day, entered after it, is suggested; a loss entered before the close stays silent; the 27C-F3 text reads "N attempts" for 50, 51 and 120 rows. Negative control: the same cases against origin/main's source fail.
- Option B adds a pg case that cannot be run here (`.pg.test.ts` needs Postgres); `pre-release-migrations.yml` is that gate.

## Size
Option A about 40 changed lines outside tests. No role, gate, reader, consent rule or audit row changes. No new warning, no AI.
