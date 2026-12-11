STATUS: WAITING-FOR-OVERWATCH

# COMP-1 PR a: a cancelled competition takes no new entries or results; a sanctioning body that would block bouts cannot be saved

MIGRATIONS: NONE

Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO". Checked at origin/main 322eeff (the brief's 3cd90091 is older). Labels per CLOUD_LANE_RULES: OBSERVED = read in code.

## Findings at origin/main

Note: the brief's path `app/api/pilot/competitions/route.ts` is at `apps/web/app/api/pilot/operations/external-competition/competitions/route.ts`.

- **25C-F5 CONFIRMED (OBSERVED).** `addCompetitionEntry` (externalCompetition.ts:185-197) reads the competition by id and never looks at `status`; `recordEntryResult` (:242-266) updates an entered entry with no competition join. Bout side refuses it at boutRecords.ts:273 ("the competition was cancelled"). Cancelling is allowed with entries and results present (setCompetitionStatus, :140-170 refuses only a live bout).
- **25C-F7 CONFIRMED (OBSERVED).** The competitions route POST (route.ts:55-63) and `createCompetition` (:96-120) accept any length; the table column is unbounded text (external_competition_migration.sql:29). `linkedEntry` (boutRecords.ts:281-283) refuses over `SANCTIONING_BODY_MAX` = 200 (boutRecords.ts:55). Only POST writes the field: PATCH changes status only, so no screen or route edits it afterwards.

Neither is already fixed.

## Fix

**F5 (externalCompetition.ts only; the entries route needs no change, it passes PilotErrors through `jsonError`):**
- `addCompetitionEntry`: read the competition `for share` (the same lock the bout side takes, so a cancel and an entry at the same moment cannot both pass: one waits) and, if `status = 'cancelled'`, throw `ValidationError('Unsupported competition_id: the competition was cancelled')`. Applies to a first entry and to re-entry of a withdrawn athlete. It runs after the safety gates, which are untouched. Reopening to planned (allowed today) restores entering.
- `recordEntryResult`: join the competition. If it is cancelled and the entry has no result yet, refuse the same way. Not-found behaviour for a withdrawn entry is unchanged.

**Before the cancellation, and corrections (the question asked for):**
- Entries and results made before the cancellation stay exactly as they are: no clearing, no audit rewrite, still listed and counted as today.
- Withdrawing an entry on a cancelled competition stays allowed (it removes someone from a meet that is off; unchanged).
- Correcting an existing result stays allowed on a cancelled competition (the entry already has a result; only a first result is refused). Reason: refusing it would freeze a wrong record, and RESULT-1 builds the Correct result form on this same write. This is a technical ruling for Overwatch to confirm or reverse at GO; if reversed, it is one condition removed.

**F7:** the competitions route POST refuses a trimmed `sanctioning_body` over 200 characters with a 400 `Unsupported sanctioning_body: no longer than 200 characters`, importing `SANCTIONING_BODY_MAX` from boutRecords.ts so the limit lives in one place (boutRecords.ts is not edited). The bout side's own wording is "1 to 200 characters"; "1 to" would be wrong here because a competition may have no body, so I drop "1 to". Competitions already saved over 200 are untouched; they stay blocked on the bout side until a way to edit the body exists, which is not in this lane (UNVERIFIED how many exist; none read here).

## Rules that stay
Who may add competitions, entries and results (COMPETITION_WRITE_ROLES) unchanged; the three safety gates and competitionSafetyGates.ts untouched; no new warnings; no AI; no migration; no page change (the entries and competitions pages already show a server error message as is, UNVERIFIED for the competition form; if it does not, QUESTION FOR App Overwatch before touching the page).

## File allowlist
- apps/web/src/server/pilot/externalCompetition.ts
- apps/web/app/api/pilot/operations/external-competition/competitions/route.ts
- apps/web/src/server/pilot/externalCompetition.pg.test.ts (entry/result cases, real Postgres)
- apps/web/app/api/pilot/operations/external-competition/competitions/route.test.ts
- docs/current/COMP1_PLAN_A.md (this plan)

Open-PR overlap check (REST, all open PRs): none touch these files. One PR only, no split.

## Test
Named: `competitions route: sanctioning body over 200 refused` and `cancelled competition: no new entry, no first result, correction and withdraw still allowed` (route.test.ts runs in `npm test`; the pg cases run in the pg suite in CI). Negative control: the same cases run against origin/main's source and must fail; recorded in the PR.

## Size
About 40 changed lines outside tests.

## Reviewers
Two fresh-context subagents after build: (1) fix vs finding and edge cases (re-entry, cancel/reopen, concurrent cancel); (2) no role, gate, reader, consent rule or audit row changed meaning across roles and organizations.

## Questions
None for Jason. For App Overwatch at GO: confirm "correction of an existing result stays allowed on a cancelled competition". Checked, not answered in: OWNER_DECISIONS.md (no ruling on cancelled competitions' entries or result corrections), CLOUD_LANE_RULES.md, this brief.

Check cadence: this session cannot schedule itself here (CAN'T: no scheduling tool used); App Overwatch's check wakes it.
