# NUTRI-1 PRs 6 to 10: food and supplements log, plan re-check and migration order

Status: PLAN for review (HIGH: minors' health data, a migration). No code, no migration file in this PR.
Parent plan: `docs/current/NUTRI1_PLAN.md` (sections 2 to 5 and 7 stand; this file only re-checks them against current main and fixes the order). Rulings: OD-2026-12-16-005 (1, 3a, 3b). Brief: App Overwatch, 2026-12-18: "a plan for NUTRI-1 PRs 6-10, the food and supplements log ... re-checks the plan against current main and lists the migration first (PR 6) ... add first, use next, remove last, and the release order ... Don't touch files #2856 or 11b will need."

## 1. Re-check against main `ab3249a5` (OBSERVED unless marked)

| Plan claim | Now | Effect |
|---|---|---|
| No nutrition tables or code exist | `athlete_supplement_uses` and `athlete_intake_logs` appear in `NUTRI1_PLAN.md` only (grep of the whole tree). No `components/*Nutrition*` or `*Supplement*`. | Nothing to reconcile; PR 6 starts clean. |
| PRs 1 to 4 on main | Migrations `athlete-recovery-checkin-measures` and `athlete-session-logs` are wired in `apply-migrations.yml` (matrix `:321-322`) and `package.json` (`pilot:apply-*`, `test:migrations:*`). Session-log routes are on main (`coach/athlete-session-logs` in `apiRouteInventory.json:5101`). | The newest analogue for PR 6 is PR 3 (#2822): 9 files, +1141/-2 of which the SQL is 146 lines, the runner 176, the pg suite 700, a no-reader guard 84, `privacyTiers.ts` +27. |
| Registrations a new table must join | `FIELD_TIERS` entries (`privacyTiers.ts:775-777` for the session log), `PUBLIC_SURFACE_FORBIDDEN_TABLES` (`:939`, session log at `:961`), `privacyTiers.test.ts` and `profileIdentity.privacy.test.ts` (one line each in #2822). | Same footprint for PR 6; no new kind of registration. |
| Long Road rows | `supplement_evidence_information` and `supplement_anti_doping_practice` are 36 rows in `seed_pathway_stage_defaults.csv` (2 keys x 18 stages). Runtime code does not read `pilot.pathway_stage_defaults`; only importers and scripts do (`contentImport/*`, `scripts/*`). | The PR 9 information route is still the first runtime reader; the plan's reading holds. |
| Files in flight | #2854 (5b) and #2856 (11a) touch `AthleteWorkspace.tsx`, `AthleteCheckInPanel.tsx`, `AfterTrainingLog.tsx`, `useEndedSessionLogs.ts`, `sessionLogScale.ts`, `recoverySeenByLines.ts`. 11b will touch `ParentHub.tsx`, a parent route, `youthRecoveryRead.ts`, `fatigueAnchors.ts`, the recovery guard. | PRs 6, 7, 8 touch none of these. PR 9 mounts the card in `AthleteWorkspace.tsx` and PR 10 in `ParentHub.tsx`: each waits for #2856 or 11b to merge, then merges main in. |
| One lesson from #2854 | A new `src/shared` file imported by a module a pg suite reaches fails `ciClassifierScopeContract` unless it is in `PG_SUITE_DEPENDENCIES` (`scripts/ci-classify-paths.mjs`). | Any shared limits file the nutrition modules import (planned `src/shared/nutritionLogLimits.ts`) is registered in the same PR as its first import (PR 7). |

## 2. The migration comes first: PR 6

PR 6 = one migration `infra/azure/pilot_slice_postgres_athlete_nutrition_logs_migration.sql`, slug `athlete-nutrition-logs`, runner `apps/web/scripts/pilot-apply-athlete-nutrition-logs-migration.mjs`, `pilot:apply-athlete-nutrition-logs` and `test:migrations:athlete-nutrition-logs` in `package.json`, the slug in the `apply-migrations.yml` matrix and its `all` list, plus the registrations in section 1.

Contents (field list, types and limits exactly as `NUTRI1_PLAN.md` sections 2.1 and 3; nothing new is decided here):
- `pilot.athlete_supplement_uses`: `product`, `batch_number`, `started_on`, `ended_on` (>= `started_on`), `dose_text`, `timing`, `note`, `long_road_pick`, `supersedes_use_id` (at most one successor), `created_by_account_id`, `created_at`.
- `pilot.athlete_intake_logs`: the five intake texts, `body_mass_coach_note`, `supersedes_intake_id` (at most one successor; a correction keeps the same athlete and gym day; one current row per athlete per day).
- Both: `organization_id` + `athlete_id`, composite foreign key to `pilot.athletes (organization_id, athlete_id)` with `on delete cascade`; length checks; no numeric or derived column anywhere (no calories, macros, dose number).
- Idempotent (`create table if not exists`, catalog-guarded constraints), no `drop`, no `begin;`/`commit;`.

Ships with it: `athleteNutritionLogs.pg.test.ts` (the cases listed in the plan's PR 6 row) and `athleteNutritionLogsNoReaderYet.test.ts`, the guard that fails any source file naming either table (the pattern of `athleteSessionLogsNoReaderYet.test.ts`; PR 7 narrows it with a named exemption, as 5b did). Size: about 400 non-test lines is the plan's estimate and is INFERRED from #2822 (SQL 146 + runner 176 + tiers 27 for one table; two tables push the SQL to about 230). If the non-test count passes 400, split into 6a supplements and 6b intake, each its own migration slug; I will decide from the real count and say so in the PR.

## 3. Migration rule applied: add first, use next, remove last

The repo's own text (`docs/AI_CONTRIBUTOR_GUARDRAILS.md:53,66`; `AGENT_KERNEL.md`, "Brief header", MIGRATIONS) says migrations are additive and idempotent and that production migrations precede the application code that depends on them. "Add first, use next, remove last" is App Overwatch's phrasing of that rule; the repo has no sentence with those exact words (searched `AGENT_KERNEL.md`, `docs/AI_CONTRIBUTOR_GUARDRAILS.md`, `docs/AI_DELIVERY_PIPELINE.md`, `CLAUDE.md`, `AGENTS.md`). Applied here:

| Step | What | PRs |
|---|---|---|
| ADD | The tables, constraints and registrations; no code reads them (the no-reader guard enforces it). | 6 |
| USE | Server module and routes, then the coach reads, then the screens. Each only reads or writes tables already in production. | 7, 8, 9, 10 |
| REMOVE | Nothing in this plan. A go-back is a code revert: the tables are additive and stay. Dropping a table would be its own later migration, after no code reads it (precedent: the `athlete-mental-skills-remove` and `dead-schema-removal` migrations in the `all` list). Not planned, not scheduled. | none |

## 4. Release order

Per OD-2026-12-14-013 (about five changes a release) and the plan's own grouping, by App Overwatch:
1. **Release A: PR 6 alone.** The migration is applied to staging, then production, through the existing workflows; the schema check passes and a read-only query confirms both tables exist before anything else ships. Nothing user-visible changes.
2. **Release B: PRs 7 and 8** (athlete routes and module, then coach routes and panel list), only after A is confirmed in production. No screen yet, so no signed-in check.
3. **Release C: PRs 9 and 10** (the Food and supplements card, then the parent card). Minors' data on screens: Jason's signed-in staging look comes first (the plan's section 4.3 is unchanged and was set for two reviewers to read before PR 9 is built; I will post PR 9 with its screen section for both lanes before building it). PR 9 waits for #2856 (and 11b if both touch the workspace file); PR 10 waits for 11b.
4. PR 11b is independent of 6 to 10 and keeps its own floor (`PARENT_RECOVERY_FROM`).

Each PR carries `MIGRATIONS:` honestly: PR 6 names the slug; PRs 7 to 10 say `NONE` and `STACKED ON:` the one before it. HIGH on all five; both lanes review each PR's plan section here first, then each build; one Opus reviewer each at most.

## 5. What I need from review

Both lanes: read this file against `NUTRI1_PLAN.md` for anything wrong or missing, with file:line, before I build PR 6. No question for Jason: every product ruling is in OD-2026-12-16-005 and `NUTRI1_PLAN.md` section 6. One question for App Overwatch: is PR 6 allowed to split into 6a and 6b if the real size passes 400? (Default if no answer: yes, split.)
