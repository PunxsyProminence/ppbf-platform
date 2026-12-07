# SKILL-1 plan: independent execution milestone (CAP-F-013)

Lane SKILL-1, started by App Overwatch on 2026-12-07 under Jason's finish plan ("Q1 A, Q2 A": finish line = the 464 core capabilities; M3 = coaching depth, physical then skill) and OD-2026-12-03-011 ("i want to get everything started that missing"). This is the plan, written before any build. It waits for "OVERWATCH: GO".

Base: `origin/main` at `fb1772d1`. Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading; UNVERIFIED = not checked.

## 1. What exists today (re-checked on `fb1772d1`)

- **CAP-F-013 is NOT BUILT** per lane CONFIRM-XW (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:54`): nothing marks an unassisted or uncued execution, and progression completions and attempts carry no assistance level.
- **Non-fight milestones** are `pilot.athlete_milestones` (`infra/azure/pilot_slice_postgres_achievements_migration.sql:227-261`), with `undone_at` from the milestone-undo migration (`pilot_slice_postgres_milestone_undo_migration.sql:39-56`). OBSERVED:
  - The primary key is `(organization_id, athlete_id, milestone_key)` (`:238-239`; the table is `:227-243`). The key must be in a closed, static catalogue: `awardMilestone` refuses any key not in `src/shared/achievementPaths.ts` (`src/server/pilot/achievements.ts:544`), and `earnedMilestoneKeys` drops unknown keys (`achievementPaths.ts:341`).
  - The row has `awarded_by_role`, `awarded_by_account_id`, `note` and `awarded_at default now()` (`:234-237`). There is no column for the evidence (a session or an attempt) and none for the day it happened, which is not always the day it is marked.
  - Athletes write to it too (`app/api/pilot/achievements/milestones/route.ts:45,140`, a self mark).
  - Every reader of the table would receive new rows: the FLOORCARD earned read (`src/server/pilot/earnedItems.ts:171,197`), `ParentDigest.tsx:72`, `ThenAndNow.tsx:57`, `PrintRoom.tsx:171`, `AthleteAchievements.tsx`, `CoachMilestoneMarker.tsx`.
  - The nearest catalogue entry is `craft.stance_and_guard`, "Stance and guard, without being told" (`achievementPaths.ts:217`). It is one fixed skill, not one milestone per skill.
- **Training attempts** (`pilot_slice_postgres_training_attempts_migration.sql:27-52`) have `context_type` / `context_id`, a metric, a target, an achieved value, `made` and `note`. They have no skill or drill column and no assistance or cue level. OBSERVED.
- **Progression** (`pilot_slice_postgres_progression_migration.sql:37-89`): gaps, drill assignments and completions. A completion is an athlete's log of assigned work, checked by a coach (`verification_status`). It is not a first unassisted performance. OBSERVED.
- **Skill identifiers.** There are three namespaces:
  - The gym's own drills, `pilot.drills` `(organization_id, drill_id)`, are versioned, and versions share `lineage_id` (`pilot_slice_postgres_drill_versioning_migration.sql:15-27`). Assignments anchor to them (`src/server/pilot/progression.ts:130-131`). HOME-1 keyed a per-drill mark on `(organization_id, lineage_id)` so that it survives new versions (`infra/azure/pilot_slice_postgres_drill_home_safe_marks_migration.sql`; `docs/current/HOME1_PLAN.md` section 3).
  - The `SK-*` codes exist only on reference-library drills.
  - The `SKILL-01..12` family ids are never column values (`src/server/pilot/skillFamilies.ts`, header, D2-B).
- **Who can open an athlete's record:** `assertActorCanAccessAthlete` (`src/server/pilot/access.ts:384-429`). Platform owner and board are refused; the gym admin and any coach of the gym are admitted; an athlete sees their own record only; a parent needs a live guardian link.
- **Evidence readers a coach already has:** `GET /api/pilot/sessions/list` (`requireRole` organization_admin, coach, athlete, `sessions/list/route.ts:14`) and `GET /api/pilot/training-attempts` (`ATTEMPT_ROLES`, `training-attempts/route.ts:23`). Parents are admitted to neither.
- **Sources that tie "without a cue" to a drill:**
  - DOC-027, quoted at `docs/content-review/ft1-drills/week-8.md:66`: "A drill progresses when the athlete can repeat the target behavior without cue inflation."
  - Domain F owner requirements (`PRODUCT_CAPABILITIES.json:355-374`): "Learning is distinct from immediate performance", "Practice performance vs actual learning", "Assistance level is useful evidence", "Overlearning and automation are useful states".

**Rulings checked** (`docs/current/OWNER_DECISIONS.md`, any wording: independent, unassisted, without a cue, assistance, milestone, take back or unmark, coach's mark). Three apply:
- OD-2026-10-17-003: the athlete may undo their own "I did it", and an undo "never touches a coach's mark".
- OD-2026-10-06-025 ruling 2: families see a coach's display name, never an account id.
- OD-2026-10-04-010: an unknown date of birth is treated as a minor.

Nothing rules on an independent-execution mark. No conflict found.

## 2. What "independent execution" is recorded as, and its source

**It is a coach's mark.** It says: *on this day, this athlete performed this drill on their own, without the coach's cue or help*. It records the evidence the coach rests it on.
- The definition is the lane brief's goal sentence. The assistance framing is domain F's "Assistance level is useful evidence" and DOC-027's "without cue inflation" (section 1).
- **There is one mark per athlete per skill: the first time.** "When" is the day the coach says it happened (`performed_on`), which may be earlier than the day it is entered.
- **Evidence is one of:**
  - a session of that athlete (`pilot.sessions`);
  - a training attempt of that athlete (`pilot.training_attempts`);
  - a note alone.

  A note (140 characters at most, the same cap as recognitions) may go with a session or an attempt, and is required when there is neither.
- **The coach decides.** Nothing computes, suggests or awards it: no AI, no rule over attempts, no threshold.
- **No assistance scale is invented.** The mark is yes, once. A graded assistance level is in no source I found, so it is not built.
- It blocks, gates and warns nothing (CLOUD_LANE_RULES, Jason's L1 rule).

## 3. What I will build (after GO): three PRs in order

**SKILL-1a: storage and server module (migration `independent-executions`).**
- New table `pilot.independent_executions`:

  | column | rule |
  |---|---|
  | `organization_id` | text, not null, references `pilot.organizations` on delete cascade |
  | `athlete_id` | text, not null; composite FK to `pilot.athletes`, on delete cascade |
  | `lineage_id` | text, not null; the gym's drill across versions (as HOME-1) |
  | `drill_id` | text, not null; the version the coach picked; composite FK to `pilot.drills` |
  | `performed_on` | date, not null |
  | `evidence_kind` | text, CHECK in `session`, `attempt`, `note` |
  | `session_id` | text, null; composite FK to `pilot.sessions` |
  | `attempt_id` | text, null; composite FK to `pilot.training_attempts` |
  | `note` | text, not null, default `''`, CHECK at most 140 characters |
  | `marked_by_account_id` | text, not null, references `pilot.accounts` |
  | `marked_at` | timestamptz, default now() |

  - Primary key `(organization_id, athlete_id, lineage_id)`.
  - A CHECK ties the kind to its columns: `session` has `session_id` only, `attempt` has `attempt_id` only, `note` has neither and a non-empty note.
  - A readiness guard refuses to run without `pilot.drills.lineage_id` and the attempts table.
  - Idempotent; no `begin;`/`commit;`. The runner pins `search_path` to `pg_catalog` (`fd656a24`).
  - No column for a score, count, rank or expiry, and no undo column (Q3).
- New `src/server/pilot/independentExecutions.ts`:
  - `markIndependentExecution`, one statement in a transaction:
    - The drill is read by `(organization_id, drill_id)`; not found is 404.
    - The session or attempt must belong to **this athlete in this gym**; otherwise 404, one answer for both cases.
    - `performed_on` must be a real date, not after the server's UTC date.
    - An existing mark for that athlete and drill lineage is a 409 that names the date already held. There is no overwrite.
  - `listIndependentExecutions(orgId, athleteId, audience)`:
    - Staff get the ids.
    - Athlete and family get drill name, date, evidence kind, note and the coach's display name. They get no account id (OD-2026-10-06-025) and no session or attempt id. Parents cannot open those records today.
  - The audit event: `entity_type 'independent_execution'`, entity_id `${athleteId}:${lineage_id}`.
- `src/server/pilot/auditEntityOwners.ts`: a resolver for that type, so the audit read scopes it to the athlete.
- `src/server/pilot/privacyTiers.ts`: the table joins `PUBLIC_RANKING_FORBIDDEN_TABLES`, because a per-athlete count of marks ranks children.

**SKILL-1b: route and the coach's panel.**
- New `app/api/pilot/achievements/independent/route.ts`:
  - `GET ?athlete_id=` for coach, organization_admin, admin, athlete, parent. This is the milestone route's reader set (`milestones/route.ts:44`), behind `assertActorCanAccessAthlete`.
  - `POST` for coach, organization_admin, admin only. This is the milestone route's staff writers without the athlete (`:45`). An athlete or parent gets 403.
- New `components/CoachIndependentMarker.tsx` on the coach Recognition page (`app/coach/recognition/page.tsx`, under the existing milestone marker, which reuses its roster):
  1. pick an athlete and one of the gym's drills (existing `GET /api/pilot/drills`);
  2. set the day;
  3. pick the evidence: a session from that athlete's list, an attempt from their attempts, or a note only (existing readers);
  4. press "Did it on their own".
  - The athlete's marks are listed beneath, with no unmark control (Q3 A).
  - The panel says that the athlete and their family see the note. That is a label, not a warning.

**SKILL-1c: the athlete's and family's read.**
- New read-only `components/IndependentSkills.tsx` ("On your own" / family: "Does it without help"): drill, date, how it was seen, the note and the coach's name, oldest first.
- It mounts beside `AthleteAchievements` in `components/AthleteWorkspace.tsx` (athlete) and `components/ParentHub.tsx` (linked guardian, Progress tab), two lines each.
- It is shown only where those pages already show the athlete's milestones, through the same `assertActorCanAccessAthlete`.
- Nothing goes on the FLOORCARD earned pages, the gym TV or the wall.

## 4. Who can read and write what

| Who | Write a mark | Read marks | Change from today |
|---|---|---|---|
| coach of this gym (any coach, OD-2026-10-12-016) | yes | yes, with the evidence ids | new route |
| organization_admin, admin of this gym | yes (as the milestone route's staff writers) | yes | new route |
| the athlete | no (403) | their own only, no ids | new route, same reach as their milestones |
| a parent with a live guardian link | no (403) | that child only, no ids; the link ends at 18, and an unknown date of birth stays linked | new route, same reach as milestones |
| volunteer, staff, board, platform_owner | no (403) | no (403, or refused by `assertActorCanAccessAthlete`) | none |
| any role, another gym | 404: athlete, drill, session and attempt are all read by `principal.organizationId` | never | none |

## 5. File allowlist

- **SKILL-1a:**
  - new: `infra/azure/pilot_slice_postgres_independent_executions_migration.sql`, `scripts/pilot-apply-independent-executions-migration.mjs`, `src/server/pilot/independentExecutions.ts`
  - changed: `src/server/pilot/auditEntityOwners.ts`, `src/server/pilot/privacyTiers.ts`
  - registration: `package.json`, `.github/workflows/apply-migrations.yml`, `src/server/pilot/migrationDispatchCoverage.test.ts`
  - this plan: `docs/current/SKILL1_PLAN.md`
  - tests: new `src/server/pilot/independentExecutions.pg.test.ts`; `auditEntityOwners.test.ts` and `privacyTiers.test.ts`, if they pin the lists
- **SKILL-1b:**
  - new: `app/api/pilot/achievements/independent/route.ts`, `components/CoachIndependentMarker.tsx`
  - changed: `app/coach/recognition/page.tsx`
  - registration: `src/server/pilot/apiRouteInventory.json`
  - tests: new `route.test.ts` beside the route; new `components/coachIndependentMarker.test.tsx`; `app/coach/recognition/page.test.tsx`
- **SKILL-1c:**
  - new: `components/IndependentSkills.tsx`
  - changed: `components/AthleteWorkspace.tsx`, `components/ParentHub.tsx`
  - tests: new `components/independentSkills.test.tsx`

Not touched: #2408's files (`earnedItems.ts`, `EarnedItemsCard.tsx`, the earned pages), GOAL-1's (`goalLinks.ts`, `app/api/pilot/coach/goal-overlap`, the goal-overlap panel in `CoachWorkspace.tsx`), PMD-1's (#2479), PHYS-1's (mobility tests and left/right differences), `achievementPaths.ts` and `pilot.athlete_milestones`.

## 6. The named pass/fail test

**SKILL-1a:** `src/server/pilot/independentExecutions.pg.test.ts`, run on the embedded Postgres:

```bash
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runTestsByPath src/server/pilot/independentExecutions.pg.test.ts --testTimeout=180000
```

It passes only if, on a real database:
1. A coach of gym A marks an athlete's drill with a session of that athlete. The athlete reads it without ids, and so does a linked parent.
2. A session or attempt of **another athlete**, or of gym B, is refused, and no row is written.
3. A gym B actor marking gym A's athlete or drill gets not-found.
4. A second mark for the same drill lineage is a 409 and keeps the first date. A new drill version does not open a second mark.
5. The CHECKs refuse a `note` mark with an empty note and a kind whose columns do not match.
6. Deleting the athlete cascades.
7. The runner applies, re-applies as a no-op, and refuses an unready database.

I will watch it fail under mutation (the athlete term dropped from the evidence check; the organization term dropped from the drill read) before calling it a guard.

- **SKILL-1b:** `app/api/pilot/achievements/independent/route.test.ts`. It carries the role matrix: POST 403 for athlete, parent, volunteer, staff, board, platform_owner; GET admitted only through `assertActorCanAccessAthlete`; the family projection has no account, session or attempt id.
- **SKILL-1c:** `components/independentSkills.test.tsx`.

Measured 2026-12-07 in this container: `milestoneUndo.pg.test.ts` passed 10 of 10 with `node --experimental-vm-modules` after `npm ci`, so pg suites run here (CAN).

## 7. Size (changed lines outside tests and this doc, INFERRED)

| PR | Size | Migration |
|---|---|---|
| SKILL-1a | ~380 (migration ~90, runner ~130, module ~150, registrations and lists ~10) | `independent-executions` |
| SKILL-1b | ~360 (route ~120, panel ~220, page and inventory ~20) | none |
| SKILL-1c | ~110 | none |

## 8. Migration, routes, roles

- `MIGRATIONS: independent-executions` (SKILL-1a), runner `pilot:apply-independent-executions`. I never apply it. Before it is applied, the SKILL-1b route returns a 500 on that table. So it is applied before SKILL-1b ships.
- One new route, `/api/pilot/achievements/independent`:
  - GET: coach, organization_admin, admin, athlete, parent
  - POST: coach, organization_admin, admin
- No existing role, gate or `requireRole` line changes.

## 9. Questions (recommended option first)

**Q1. QUESTION FOR App Overwatch: store the mark in a new table, or extend `pilot.athlete_milestones`?**
- **A (recommended): new table `pilot.independent_executions`.** The milestone table's key is a closed static catalogue, while a skill here is a gym drill row. It has no evidence or "day it happened" column, so it needs a migration either way. Every milestone reader would receive the new rows, the FLOORCARD earned read among them (section 1), and that is out of scope.
- **B: extend `pilot.athlete_milestones`.** Use a key family `independent.<lineage_id>`, add evidence and `performed_on` columns, and filter the new keys out of every existing reader. That touches `earnedItems.ts` (#2408's) and the catalogue checks.

Checked, not answered in: OWNER_DECISIONS.md, docs/research/, W4_SIZING.md, this brief.

**Q2. QUESTION FOR App Overwatch: what is "a skill" for this milestone?**
- **A (recommended): one of the gym's own drills, followed across versions (`lineage_id`).** This is what coaches assign (`progression.ts:130`) and what DOC-027 ties "without cue inflation" to. HOME-1 made the same choice.
- **B: an `SK-*` skill code.** Only reference-library drills carry one, so a gym-authored drill could never be marked.
- **C: a skill family `SKILL-01..12`.** Too coarse: "Jab System" is one family.

Checked, not answered in: OWNER_DECISIONS.md, docs/research/, W4_SIZING.md, this brief, `skillFamilies.ts` header (D2-B).

**Q3. QUESTION FOR App Overwatch: can a coach take back a mark made in error?**
- **A (recommended): no take-back in this lane.** This is how a coach's milestone award works today: no unmark and no DELETE (`CoachMilestoneMarker.tsx:33-36`). OD-2026-10-17-003's undo is the athlete's own mark only.
- **B: the coach withdraws it.** The row is kept with a withdrawn time and an audit event, and reads leave it out. This adds a column and a control.

Checked, not answered in: OWNER_DECISIONS.md (OD-2026-10-17-003 covers the athlete's own mark only), docs/research/, W4_SIZING.md, this brief.

## 10. Not built

- An assistance scale.
- Any automatic or AI award or suggestion.
- Retention or "still independent later" checks (CAP-F-002/003 territory).
- Showing marks on FLOORCARD pages, the gym TV, the wall or in print.
- Parent or athlete writes.
- Any change to `pilot.athlete_milestones` or the milestone catalogue.
