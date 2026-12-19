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
- `pilot.athlete_supplement_uses` (primary key `(organization_id, use_id)`, `use_id` text): `product`, `batch_number`, `started_on`, `ended_on` (>= `started_on`), `dose_text`, `timing`, `note`, `long_road_pick`, `supersedes_use_id` (at most one successor), `created_by_account_id`, `created_at`.
- `pilot.athlete_intake_logs` (primary key `(organization_id, intake_id)`, `intake_id` text): `day` (`date`, the gym day the row is for), the five intake texts, `body_mass_coach_note`, `supersedes_intake_id`, `created_by_account_id`, `created_at`.
- Both: `organization_id` + `athlete_id`, `created_by_account_id` and `created_at` (system columns), composite foreign key to `pilot.athletes (organization_id, athlete_id)` with `on delete cascade`; length checks; no numeric or derived column anywhere (no calories, macros, dose number).
- The correction chain, by mechanism (so the pg tests can be written to it; names PROPOSED, catalog-guarded so a re-run converges):
  - at most one successor: a unique index on `(organization_id, supersedes_use_id)` and on `(organization_id, supersedes_intake_id)` (null rows do not collide);
  - one current row per athlete per day: a unique partial index on `(organization_id, athlete_id, day) where supersedes_intake_id is null` (one root per day) which, with the one-successor rule, makes each day one unbranched chain whose current row is the one nothing replaces;
  - a correction keeps the same athlete and gym day and cannot cross athletes: a composite self foreign key `(organization_id, athlete_id, day, supersedes_intake_id)` to `(organization_id, athlete_id, day, intake_id)` (needs a matching unique key on those four columns); supplements use `(organization_id, athlete_id, supersedes_use_id)` to `(organization_id, athlete_id, use_id)` the same way;
  - the chain cannot be branched (second successor refused by the first index) or cross athletes or days (refused by the self key); these are the pg cases.
- No numeric or derived column anywhere: a catalog test asserts every column of both tables is text, date, timestamp or a key (no integer, numeric or float type), the owner's rule against calories, macros and dose numbers.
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
1. **Release A: PR 6 alone.** The migration is applied to staging, then production, through the existing workflows; the production schema check passes (its result, not a hand query, is the gate, if the workflow prints the tables; I will confirm which step prints it when PR 6 is built) and both tables are confirmed before anything else ships. Nothing user-visible changes.
2. **Release B: PRs 7 and 8** (athlete routes and module, then coach routes and panel list), only after A is confirmed in production. No screen yet, so no signed-in check.
3. **Release C1: PR 9** (the athlete's Food and supplements card), with the youth's "who can see this" line, from the same `recoverySeenByLines.ts` pattern and truthful words (coaches and gym staff, and a parent linked to your account), shown for a youth only. It sits directly beside EACH youth entry area, and in particular directly beside the "Note for the coach about body mass" box: that label tells a minor the note is for the coach, while a linked parent can read it (`NUTRI1_PLAN.md` 4.5), so the line must name the parent there or the label over-promises. The line placement is in PR 9's screen section, posted for both lanes to read before PR 9 is built. Minors' data on screens: Jason's signed-in staging look comes first. PR 9 waits for #2856 (and 11b if both touch the workspace file).
4. **Release C2: PR 10** (the parent card), in a LATER release than C1, with a floor constant `PARENT_NUTRITION_FROM` set by App Overwatch to the gym DAY AFTER C1's real production release, failing closed (`{nutrition:null}`) while unset: the same sequence as 11a then 11b, so a youth who wrote before the line was live is never read by a parent. PR 10 waits for 11b and for C1.
5. PR 11b is independent of 6 to 10 and keeps its own floor (`PARENT_RECOVERY_FROM`).

Each PR carries `MIGRATIONS:` honestly: PR 6 names the slug; PRs 7 to 10 say `NONE` and `STACKED ON:` the one before it. HIGH on all five; both lanes review each PR's plan section here first, then each build; one Opus reviewer each at most.

## 5. What I need from review

Both lanes: read this file against `NUTRI1_PLAN.md` for anything wrong or missing, with file:line, before I build PR 6. No question for Jason: every product ruling is in OD-2026-12-16-005 and `NUTRI1_PLAN.md` section 6. One question for App Overwatch: is PR 6 allowed to split into 6a and 6b if the real size passes 400? (Default if no answer: yes, split.)
