# PICKERS-1 plan (PR a): staff pickers that go silently empty, and one silent drop

Lane PICKERS-1, started by App Overwatch 2026-12-11 from REVIEW-3P findings. Plan only; nothing is built before "OVERWATCH: GO". Line numbers are at origin/main a69b544 (the brief cited fb5bbcdd; the four pages are unchanged since, checked with git log).

Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched picker, roster, could not be read, retry, rotation, silent: no ruling on a failed picker read or on rotation minutes), docs/current/CLOUD_LANE_RULES.md. No questions.

## Findings confirmed at origin/main (OBSERVED)

| Finding | Confirmed | Where |
|---|---|---|
| 6D-F3 | yes | `apps/web/app/coach/cards/page.tsx`: roster read `:246-262` and programs read `:263-269` have no else branch for a non-ok answer; a thrown read only sets `drillsUnreadable`/`cardsUnreadable` (`:285-286`). The athlete select (`:531`) and program select (`:548`) render empty. `handleIssue` `:361-367` says only "Pick an athlete." / "Pick a program." |
| 18C-F8 | yes | `app/coach/floor-groups/page.tsx`: roster read `:113-116` ignores a non-ok answer; a throw is caught `:119-121` and reported as a plan-load failure. The "Athlete to place" select `:351` renders empty; `handlePlace` `:192` says only "Pick an athlete to place." |
| R2 B-F14 | yes | `app/coach/floor-groups/page.tsx:151-156`: `Number(rotation)` of text gives NaN, JSON turns it into null, and the server (`apps/web/app/api/pilot/coach/floor-groups/route.ts:109-113`: whole minutes 1 to 120, and null counts as omitted) accepts it, so the plan is created with no rotation and no message. |
| 12E-F9 | yes | `app/operations/external-competition/page.tsx:177` and `:182`: `if (!response.ok) return;` and a silent `catch`; picker `:585` empty. |
| 12E-F9 (same pattern) | yes | `app/operations/wrestling-league/page.tsx:188` and `:193`: same silent return and catch; picker `:565` empty. |

None is already fixed.

## Split (two PRs, in order, each its own draft PR and GO)

**PR a (this one): the coach pages**: 6D-F3, 18C-F8, R2 B-F14.
**PR b: the two operations pages**: 12E-F9 (external competition, wrestling league). Opens after PR a merges, from origin/main under a new branch name.

## Fix per finding (PR a)

- **6D-F3 (cards).** Move the roster and programs reads into one `loadPickers(signal)` that sets `rosterUnreadable` / `programsUnreadable` on a non-ok answer or a throw, and clears them on success. When the athlete picker is unreadable it shows "The athlete list could not be read." with a "Try again" button (re-runs `loadPickers`); same for the program picker ("The program list could not be read."). Issue with nothing picked says why: "The athlete list could not be read, so a card cannot be issued to one athlete. Try again." (program likewise); with a readable list the old "Pick an athlete." / "Pick a program." stay. Who is listed is unchanged (same filter: active programs only; roster as the server sends it). Reuses the page's existing "could not be read" wording and the drill picker's pattern.
- **18C-F8 (floor groups).** Same: `athletesUnreadable` on a non-ok answer or a throw of the roster read only (a plan-load failure keeps its own message); "The athlete list could not be read." plus "Try again" shown where the "Athlete to place" picker is (that block now also shows when the read failed, so the message is visible); "Place here" with no athlete says "The athlete list could not be read, so nobody can be placed. Try again." Listing unchanged.
- **R2 B-F14 (rotation minutes).** Chosen: refuse the entry with a message (not a field block, so the paste/typing is not eaten). In `handleCreatePlan`, a non-blank value that is not whole digits (`/^\d+$/`) stops before the POST and says "Rotation minutes must be a whole number, or left blank." The plan is not created and the typed value stays. Blank still means no rotation. The 1 to 120 range stays the server's rule and message (`route.ts:113`), unchanged.
- **PR b (12E-F9).** Both pages: the athlete read sets `athletesUnreadable` on non-ok or throw; the entry/roster picker shows "The athlete list could not be read." with "Try again"; the add button stays disabled and the line says why. The role-refused case is the same failure for the user: the comment at `:166-168` ("a refused list simply sees no options") is replaced, the POST remains the real gate. Picker reads only; nothing else on those pages is touched.

Unchanged: who is listed in each picker, every role, gate, reader, consent rule and audit row (no API, route or permission line is touched), no new warning beyond "could not be read", no AI, no migration.

## File allowlist (PR a)

`apps/web/app/coach/cards/page.tsx`, `apps/web/app/coach/floor-groups/page.tsx`, their two `page.test.tsx`, this plan doc. PR b: the two operations pages (picker reads only) and their two `page.test.tsx`. No open PR touches any of them (checked all open PRs' files by REST on 2026-12-11).

## Named test and negative control

`cd apps/web && npx jest --runInBand app/coach/cards/page.test.tsx app/coach/floor-groups/page.test.tsx`. New cases: a refused roster read (and a thrown one) shows "could not be read", a retry that succeeds fills the picker, Issue and Place say why and send nothing; same for programs; rotation "abc", "1.5", "1e2" refuse with the message and make no POST, "" and "20" still post. Negative control: the same new cases run against origin/main's two page sources and must fail. Also `tsc --noEmit` and eslint on the changed files.

## Size

About 110 changed lines outside tests for PR a; about 80 for PR b. Both well under 400.

## Reviewers (before READY)

Two fresh-context subagents: (1) fix against the finding and edge cases (abort, retry racing a load, the arrival-athlete preselect on cards still working after a retry); (2) no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations.
