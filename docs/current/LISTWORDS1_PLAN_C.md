# LISTWORDS-1 PR c plan: the coach's finished-session list shows the session's own contact level (D27)

Read at origin/main `24317a0` (PR a #2693 and PR b #2713 merged; #2661 merged earlier). Plan only: no source changes in this PR until "OVERWATCH: GO".

D27 is an AI decision (two Claude reviewers who read main at 1e1478a9 and ran nothing; they disagreed, and the lane brief records the narrower option) under Jason's words of 2026-12-11, "i am going to let AI finsih an approve everything, ill review everything at the end of the build". It is not Jason's own ruling.

## Finding, confirmed at origin/main (OBSERVED)

**D27 (27D-F1): CONFIRMED.**
- `apps/web/components/FinishedSessions.tsx:92-` (the run row, ~149-175): each finished session shows its date, state, plan name and version, class title, who ran it, counts and end notes, and the athletes marked. It shows no contact level of any kind.
- `apps/web/app/api/pilot/session-scripts/runs/route.ts:71-97` (`?finished=true`) projects named fields only; no contact field.
- `apps/web/src/server/pilot/sessionScriptRuns.ts:1158-1176` (`listSettledRunsForOrganization`) already joins the run to the plan version it was delivered from (`s.script_id = r.script_id`), and that plan has `contact_structure` (`non_contact`, `contact`, `split_non_contact_then_contact`, `observation_only`; `infra/azure/pilot_slice_postgres_session_scripts_migration.sql:41`).
- The route is staff only (`RUN_ROLES` = coach, admin, organization_admin; route.ts:58).

## Fix (the session's own level only)

- `sessionScriptRuns.ts`: the settled-runs read also selects `s.contact_structure as contact_structure` (the delivered version's own value; null for a plain session, which has no plan). One more column on the join the read already makes; `SettledSessionRun` gains the field.
- `runs/route.ts`: the `finished=true` projection names `contact_structure`.
- `FinishedSessions.tsx`: the run's heading line shows the level in plain words when there is one: "Non-contact", "Contact", "Non-contact, then contact", "Observation only". A plain session (no plan) shows nothing: an unknown level is not shown as "non-contact" or as zero.
- No athlete's contact level, adult or minor, is read or shown. No sum, count or running total across sessions (OD-2026-10-17-018 holds: one session's own level is not a cumulative number). Families and athletes get no new field: the route refuses them already. The class title line is unchanged.
- No role, gate, reader, consent or audit change; no new warning for minors.

## File allowlist (exact)

Source:
- `apps/web/components/FinishedSessions.tsx`
- `apps/web/app/api/pilot/session-scripts/runs/route.ts`
- `apps/web/src/server/pilot/sessionScriptRuns.ts`

Tests:
- `apps/web/components/finishedSessions.test.tsx` (add cases)
- `apps/web/app/api/pilot/session-scripts/runs/route.finished.test.ts` (add cases)
- `apps/web/src/server/pilot/sessionScriptRunsContactLevel.test.ts` (new; the read's query text and row pass-through)

No migration, no shared add-a-line file.

## Test (pass/fail, named)

`cd apps/web && npx jest components/finishedSessions.test.tsx app/api/pilot/session-scripts/runs/route.finished.test.ts src/server/pilot/sessionScriptRunsContactLevel.test.ts`

Cases: each of the four levels reads in its words on a scripted run; a plain session shows no level; the route projects `contact_structure` and nothing about any athlete's level (the `present` entries keep exactly `athlete_id` and `full_name`); the read selects the level from the delivered plan version and is scoped to the organization. Negative control: the same cases run against origin/main's source and must fail; recorded in the PR. A real-Postgres case is added only if the existing run-list pg suite can take one in the same file set; it cannot run in my sandbox, so CI's pg shards would be its only run (said in the PR).

## Size

About 30 changed lines outside tests.

## Checked against rulings

OD-2026-10-17-018 (no weekly or cumulative contact number; counts only): kept, one session's own level is not a running total. OD-2026-10-10-003 items 3 and 4 (staff only list): kept. No ruling blocks this work: no CONFLICT. No open PR holds these files (checked at the time of this plan).
