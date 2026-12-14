# LISTWORDS-1 PR b plan: the class row on /schedule names the attached plan, to staff only (D12)

Read at origin/main `3300bae` (PR a merged as #2693). Plan only: no source changes in this PR until "OVERWATCH: GO".

D12 is an AI decision (two Claude reviewers who read main at 1e1478a9 and ran nothing) under Jason's words of 2026-12-11, "i am going to let AI finsih an approve everything, ill review everything at the end of the build". It is not Jason's own ruling.

## Finding, confirmed at origin/main (OBSERVED)

**D12 (12B-F9, Q-DC-2): CONFIRMED.**
- `apps/web/src/server/pilot/schedulerDb.ts:27-31`: a class carries `script_id`, but "listSchedulerStore and getSchedulerClassById do not select it, because reading a class's plan is SP-4's". #2597 (the other lane that touched this file) has merged.
- `schedulerDb.ts:92-100`: the classes select has no plan column, so `GET /api/pilot/scheduler` and the class row on `app/schedule/page.tsx` (~1185-1200) cannot name the plan.
- Staff already read plans, and the coach's own class screen names the plan (`sessionRunClass.ts:~525-556`: newest version of the lineage, `head.name`).
- `listSchedulerStore` has one caller, the GET route (`app/api/pilot/scheduler/route.ts:919`).

## Fix

- `schedulerDb.ts`: the classes read in `listSchedulerStore` also selects `plan_name`: the name of the newest version in the lineage of the plan the class links to, in the same organization (the rule `sessionRunClass.ts` already uses), or null. Only the name; `script_id` is not selected. The now-stale comment at lines 27-31 is updated; `SchedulerClass` gains `plan_name?: string | null`.
- `route.ts`: no change planned. The family projection `familyClass` is an explicit allowlist (route.ts:629), so `plan_name` cannot reach an athlete or parent; staff rows are spread and carry it. A test pins both.
- `app/schedule/page.tsx`: the class row shows `Plan: <name>` under the time line when `plan_name` is present. A retired plan still shows its name (the coach screen shows it too).
- No role, gate, reader, consent or audit change. Families and athletes get no new field. No contact level is shown.

## File allowlist (exact)

Source:
- `apps/web/src/server/pilot/schedulerDb.ts`
- `apps/web/app/schedule/page.tsx`
- `apps/web/app/api/pilot/scheduler/route.ts` only if a type needs the field (none expected)

Tests:
- `apps/web/src/server/pilot/schedulerClassPlanName.test.ts` (new)
- `apps/web/app/schedule/classPlanName.test.tsx` (new)
- `apps/web/app/api/pilot/scheduler/route.test.ts` (add cases)

No migration, no shared add-a-line file.

## Test (pass/fail, named)

`cd apps/web && npx jest src/server/pilot/schedulerClassPlanName.test.ts app/schedule/classPlanName.test.tsx app/api/pilot/scheduler/route.test.ts`

Cases: the store's class select names the lineage head's plan and is scoped to the organization (query text and a row passed through); a staff GET carries `plan_name`; an athlete and a parent GET carry no `plan_name` and no `script_id`; the page row shows `Plan: <name>` when present and nothing when null. Negative control: the same cases run against origin/main's source and must fail; recorded in the PR.

## Size

About 40 changed lines outside tests.

## Checked against rulings

No owner ruling blocks it: it adds a read for staff only and no reader. OD-2026-10-17-018 is not touched. No open PR holds these files at the time of this plan (to be re-checked before push).

Later: PR c (D27, `apps/web/components/FinishedSessions.tsx`), its own plan and GO after this merges.
