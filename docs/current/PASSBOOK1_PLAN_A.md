# PASSBOOK-1 plan (PR a of 2): the confidence, reset and frustration panels

Read-only plan. Re-checked at origin/main `0c89e48` (the brief quoted `cc8384ac`; line numbers below are at `0c89e48`). Paths under apps/web.

## Findings, confirmed at origin/main (OBSERVED)

| Id | Confirmed? | Where |
|---|---|---|
| 28D-F1 | YES | `src/server/pilot/confidenceEntries.ts:203-206`: the cursor subquery has `and b.removed_at is null`, so a removed cursor row returns no bound and the page is empty. `resetEntries.ts:203-205` and `frustrationResponses.ts:179-182` have no such clause (they do not have F1). `ConfidenceEntries.tsx:160-162` works around it client-side; the page-after-remove at `:179-187` still sends the removed id if another coach removed it. |
| 28D-F2 | YES | `ResetEntries.tsx:146-149` and `FrustrationResponses.tsx:137-140`: `if (!response.ok) return refusedWith(response)` treats a lost answer (fetch throws, or 5xx) as "Nothing was changed" (the hold() catch, `:104`; `refusedWith`, `:115`) and keeps the entry. `ConfidenceEntries.tsx:147-159` re-reads instead. |
| 28D-F3 | YES | `ResetEntries.tsx:223` and `FrustrationResponses.tsx:212`: `entries.length === 0` shows "No ... recorded yet" even when `more` is true. `ConfidenceEntries.tsx:247` checks `more`. |
| 28D-F4 | YES | `ConfidenceEntries.tsx:89-95`, `ResetEntries.tsx:88-94`, `FrustrationResponses.tsx:79-85`: the read runs only when `athleteId` changes. `components/useRereadOnReturn.ts` exists and is not used by these panels. |
| 28D-F5 | YES | `ConfidenceEntries.tsx:217`, `ResetEntries.tsx:193`, `FrustrationResponses.tsx:167`: the "unavailable" text says "try again" with no control. The form needs the word lists from the read, so it cannot be drawn until a read succeeds. |
| 28D-F6 | YES | The draft's `observedOn` is set once at mount and after each save (`ConfidenceEntries.tsx:65,144`; `ResetEntries.tsx:63,143`; `FrustrationResponses.tsx:57,134`). The server's own default, `coalesce($4::date, current_date)` (`confidenceEntries.ts:177`), uses the database clock, not the gym day, so the server is left alone. |

None is already fixed. Nothing in docs/current/OWNER_DECISIONS.md rules on passbook paging, re-read, retry or entry date (grepped; no conflict).

## Split (2 PRs)

**PR a (this plan's build): paging and Remove (F1, F2, F3).**
- F1: `confidenceEntries.ts` cursor subquery drops `and b.removed_at is null` (still scoped to the same organization and athlete). `ConfidenceEntries.tsx`: after Remove, keep the paging cursor as it is (delete the cursor-swap and the re-read-first-page branch at `:160-176`, now unneeded); the "Show older" button stays when `more` is true even if every loaded entry was removed.
- F2: `ResetEntries.tsx` and `FrustrationResponses.tsx` Remove copy `ConfidenceEntries.tsx:147-159`: a refusal (400/403/404) shows the route's words; a lost answer or 5xx says "It is not known whether that was removed" and re-reads the first page.
- F3: reset and frustration empty line only when `!more`; with `more` and nothing shown, the "Show older" button is the next control (same as confidence). No new warning text.
- Files: ConfidenceEntries.tsx, ResetEntries.tsx, FrustrationResponses.tsx, confidenceEntries.ts, and their tests (`components/confidenceEntries.test.tsx`, `resetEntries.test.tsx`, `frustrationResponses.test.tsx`, `src/server/pilot/confidenceEntries.pg.test.ts`). Reset and frustration servers: not needed.
- Named test: `npx jest components/confidenceEntries.test.tsx components/resetEntries.test.tsx components/frustrationResponses.test.tsx` (pass/fail), plus the `.pg` cursor case for CI (a removed cursor still pages the older entries).
- Negative control: the same new cases run against origin/main's three components and `confidenceEntries.ts` and fail.
- Size: about 120 changed lines outside tests.

**PR b (after a merges, its own plan and GO): read lifecycle and date (F4, F5, F6).**
- F4: each panel's read becomes a `useCallback(signal)` run by `useRereadOnReturn(read)` (no `everyMs`, so no polling). A re-read replaces the loaded list with the first page and leaves the draft untouched; it is skipped while a save, remove or older load is in flight.
- F5: the unavailable text gets a "Try again" button that calls the same read (55px tap floor, existing `btn` classes). The form stays hidden until a read succeeds, because its word lists come from the read.
- F6: the draft holds the coach's own date only once they change it; otherwise the date shown and saved is `gymDayIso()` computed when rendered and when saving. The save sends the gym day then. The server is not changed.
- Size: about 150 changed lines outside tests.

## Rules that stay
Who reads and writes these entries, the roles, gates, consent and audit rows: unchanged. No migration. No new warning. No AI. No permission change. Nothing on the list of files other open lanes hold is touched (PASSBOOK-1 is the only lane on these four files; no open PR title matches them).

MIGRATIONS: NONE
