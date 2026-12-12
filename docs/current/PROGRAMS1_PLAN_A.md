# PROGRAMS-1 plan (26D-F7, 26D-F8, 26D-F11)

Read-only plan. Checked at origin/main cc8384a (2026-12-11). No code in this PR.

## OWNER_DECISIONS check
Searched `docs/current/OWNER_DECISIONS.md` for program, phase, membership, "program name", "future phase", "upcoming", "gym day" (any wording). Nothing rules on program names, archived programs or future-dated phases. Only the FT1c screen-name row (a label) and the unrelated gym-day rulings for other records turn up. No CONFLICT.

## Findings at origin/main
- 26D-F7 CONFIRMED. `apps/web/app/admin/program-phases/page.tsx:145-149` is a free-text input. `programPhases.ts:61-65` and `startPhase` insert any name; `app/api/pilot/admin/program-phases/route.ts:54` only trims. The programs migration header (`pilot_slice_postgres_programs_migration.sql:7-11`) names this drift.
- 26D-F8 CONFIRMED. `app/api/pilot/admin/memberships/route.ts:51-52` only checks non-empty; `programMemberships.ts:86-90` inserts the string; `programs.ts:58-61` is the catalog read and is never consulted on write.
- 26D-F11 CONFIRMED. `programPhases.ts:67-75` closes the open phase at `started_on - 1` for any start date. `admin/program-phases/page.tsx:194-195` shows every `ended_on === null` row as "current". The only reader of `pilot.program_phases` is this route and page (grep), so no other screen reads "current".

## Split
### PR a: names (F7 + F8), about 120 lines outside tests
- `programs.ts`: new `resolveLiveProgram(orgId, name)`. Case and space insensitive match on the catalog's own key (`lower(btrim(program_name))`, same as `pilot_programs_name_unique`). Returns the catalog spelling. Unknown -> ValidationError "That program is not in this gym's program list. Pick one from the list." Archived -> ValidationError "That program is archived. Reactivate it on the Memberships page or pick an active one."
- `programMemberships.ts` `createMembership`: calls it, stores the catalog spelling (F8: unknown and archived refused). The route's existing 404 for an athlete outside the org is unchanged (athlete check first).
- `programPhases.ts` `startPhase`: calls it, stores the catalog spelling (F7: unknown refused). Archived: allowed for phases (the brief asks only for unknown to be refused; stated, not decided by me).
- Phases page: the Program text input becomes a select of the programs from `GET /api/pilot/admin/programs` (the read the memberships page already uses; coaches and admins already may read it), same loading/unavailable handling as the memberships picker; an empty list says to add a program on the Memberships page.
- Not touched: existing rows with a non-catalog name stay as they are (no migration, no backfill, no rewrite). `ended_on`, roles, gates, audit rows, reader lists unchanged.
- Files: `app/admin/program-phases/page.tsx` (+test), `programs.ts`, `programMemberships.ts` (+test, +pg test), `programPhases.ts` (+pg test), the two routes (+tests).

### PR b: future phase (F11), about 100 lines outside tests, after a merges
- No migration needed. `idx_program_phases_one_open` allows one `ended_on is null` row per program. A start date after the gym day (America/New_York, `gymDayOf(new Date())`) closes the running phase at `started_on - 1` (a future end date, as today) and the new row is the one open row. Whether a phase is current is then derived, not stored: current = started on or before the gym day and (no end or end on or after the gym day); upcoming = starts after the gym day; closed = ended before the gym day.
- `programPhases.ts` returns a `state` for each row from the gym day; `listPhases` orders current, upcoming, closed. `route.ts` unchanged except the timeline message. The page shows current and upcoming as two badges, and "End phase" is offered only on a phase with no end date.
- A second future phase while one is upcoming: refused unless it starts after the upcoming one (same timeline rule as today), with the existing message.
- Files: `programPhases.ts`, `program-phases/route.ts`, `admin/program-phases/page.tsx`, their tests.

## Named tests (each PR)
- PR a: `apps/web/src/server/pilot/programs.test.ts` plus `programMemberships.test.ts`, `programPhases.pg.test.ts` and the two route tests: unknown, archived, case variant (stores catalog spelling), cross-organization name (refused as unknown). Command: `npx vitest run` on those files. Negative control: same cases run against origin/main's source and fail.
- PR b: `programPhases.pg.test.ts` "a future phase leaves the running phase current": the running phase stays current today and is closed the day before the new start; the new row reads upcoming; on its start day it reads current. Negative control the same way.

## Rules held
Who reads and writes each record unchanged (`PHASE_READ_ROLES`, `PHASE_WRITE_ROLES`, `MEMBERSHIP_ROLES`, the page's `allowedRoles`). No new warnings, no AI, no gate change, no migration.

## Files other open lanes hold
None of ours overlap the lane list in the brief other than PROGRAMS-1 itself.

## Questions
None. Two choices flagged for Overwatch to correct in the GO: (1) a case-variant name is accepted and stored as the catalog spelling rather than refused; (2) archived programs are refused for memberships only, as the brief words it.

MIGRATIONS: NONE
