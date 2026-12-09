# SKREG-2 plan: a coach marks a "lower than an earlier rating" pair reviewed

Lane SKREG-2, started by App Overwatch on 2026-12-08 on Jason's word ("add the
mark reviewed button as its own lane"), under Jason's finish plan ("Q1 A, Q2
A") and OD-2026-12-03-011 ("i want to get everything started that missing").
Core capability CAP-F-009 "Skill regression" (`PRODUCT_CAPABILITIES.json:4244`).
It builds the one step SKREG-1 left out (`docs/current/SKREG1_PLAN.md` section 5,
"Not built: mark reviewed").

Read on `origin/main` at `4a24727` (SKREG-1 merged as `22e0c938`). Every
file:line below was re-read there and is OBSERVED unless marked. This file is
the plan. OVERWATCH: GO for SKREG-2a (storage only) on #2506, 2026-12-08;
SKREG-2a merged as `f5e8ed3b` on 2026-12-09. Question 1 was answered by Jason
on 2026-12-09, "A for both" (relayed by OVERWATCH on #2506): a reviewed line
stays where it is (section 10).

**Re-read for SKREG-2b on `origin/main` at `fda7f4f` (2026-12-09).** Since
`4a24727`, none of 2b's files changed except `apiRouteInventory.json` (four
add-a-line entries: OUTCOME-1b, FRUST-1b, RESET-1b, CONF-1b; the two
`/api/pilot/coach/assessments` entries are at :4843 and :4873). The section 1
citations hold at `fda7f4f` (`present` :240-252, `raterRoleWord` :125-129,
route `requireRole` :77/:127, `assertActorCanAccessAthlete` :79/:132, the went-back
read :85-91, page `allowedRoles` :339, the pair `<li>` :518). The table exists
on main (`f5e8ed3b`); 2b adds no migration.

`docs/content-review/w4-sizing/W4_SIZING.md` has no section for CAP-F-009 or
SKREG (grep for `CAP-F-009|SKREG|skill regression`, OBSERVED); the sources are
this lane's brief and SKREG-1's merged plan and code.

## 1. What exists on main from SKREG-1

- **Rule and reader.** `apps/web/src/server/pilot/skillRatingWentBack.ts`:
  `findSkillRatingsWentBack` (:93-122, pure) and `listSkillRatingsWentBack`
  (:214-261, one SQL read, :151-192). For each of the twelve skill families
  the NEWEST rating is compared with (a) the rating just before it and (b) the
  newest rater's own previous rating of that family; at most two pairs per
  family. Each pair returned carries family, `compared_with`, and for each side
  level, label, `administered_on`, `rated_by` ("you", a staff name through
  `getStaffDisplayName` for an active member only, else a role word from
  `raterRoleWord`, :125-129) and `rated_by_you`. **No assessment id is
  returned** (`present`, :240-252), so a pair cannot yet be named by a client.
- **Route.** `GET /api/pilot/coach/assessments`
  (`apps/web/app/api/pilot/coach/assessments/route.ts`): `requirePrincipal`,
  `requireRole(coach, organization_admin, admin)` (:55, :77),
  `assertActorCanAccessAthlete` (:79), organization always the principal's.
  Adds `skill_ratings_went_back`, or `skill_ratings_went_back_unavailable: true`
  when that read fails (:85-91). POST (:124-189) records jump, skill-rating and
  mobility kinds behind the same gate.
- **Screen.** `/coach/assessments` (`apps/web/app/coach/assessments/page.tsx`,
  `allowedRoles={['coach','admin']}`, :339): "Lower than an earlier rating" list
  inside "Skill ratings" (:494-534), one `<li>` per pair (:517-524), no alert
  role, no colour state, no count.
- **Rating rows.** `pilot.assessments`, primary key `(organization_id,
  assessment_id)` (`infra/azure/pilot_slice_postgres_multiorg_migration.sql:83`),
  athlete FK cascades (:84). The history already returns each row's
  `assessment_id` to the same roles (`assessmentResults.ts` `toEntry`, :375).
  Rating rows are only ever inserted by this route (`recordSkillRatings`).

## 2. The table: `pilot.skill_rating_pair_reviews` (new, append-only)

One row = one coach's dated mark that they reviewed one pair, with an optional
note. A changed mind is a new row; nothing a coach wrote is overwritten (036a
section 5, D1, "Nothing a coach wrote is ever overwritten; a correction is a new
entry").

| Column | Type | Notes |
|---|---|---|
| `organization_id` | text not null | |
| `review_id` | uuid not null default `gen_random_uuid()` | PK `(organization_id, review_id)` |
| `athlete_id` | text not null | |
| `earlier_assessment_id` | uuid not null | the pair's earlier rating row |
| `newer_assessment_id` | uuid not null | the pair's newer rating row |
| `note` | text not null default `''` | optional; `char_length(note) <= 500` (the rating note's cap, `assessmentResults.ts` `parseNote`, :202) |
| `reviewed_by_account_id` | text null | FK `pilot.accounts` **on delete set null** (GOAL-1a's pattern) |
| `reviewed_by_role` | text not null | check in (`coach`, `organization_admin`, `admin`); kept so a removed account still reads as a role word |
| `reviewed_at` | timestamptz not null default `now()` | stamped `now()` by the guard, whatever was sent |

**Keys and cascades.**
- `(organization_id)` -> `pilot.organizations` on delete cascade.
- `(organization_id, athlete_id)` -> `pilot.athletes` on delete cascade.
- `(organization_id, earlier_assessment_id)` and `(organization_id,
  newer_assessment_id)` -> `pilot.assessments(organization_id, assessment_id)`
  on delete cascade. Composite keys, so a row can never name another gym's
  rating or child.
- `reviewed_by_account_id` -> `pilot.accounts` on delete set null. No purge of
  an athlete, a rating, a gym or an account is blocked.
- Check `earlier_assessment_id <> newer_assessment_id`.
- Indexes: the read `(organization_id, athlete_id, newer_assessment_id,
  earlier_assessment_id, reviewed_at desc)`; the two cascades
  `(organization_id, earlier_assessment_id)` and `(organization_id,
  newer_assessment_id)`.

**Guard trigger** (`pilot.skill_rating_pair_reviews_guard`, before insert,
update, delete; shaped as `goal_links_guard` and
`session_run_objective_outcomes_guard` on main):
- DELETE by hand refused (`SKILL_RATING_REVIEW_IS_NOT_DELETED`); a cascade
  (`pg_trigger_depth() > 1`) goes through.
- UPDATE refused (`SKILL_RATING_REVIEW_IS_FIXED`), except from inside another
  trigger when the only change is `reviewed_by_account_id` set null.
- INSERT:
  - both rating rows are this organization's, this row's athlete's,
    `assessment_type = 'skill_rubric'`, the same `protocol_id` (one family),
    starting `ppbf-skill-rating-`, `administered_on` set, and the earlier is
    before the newer in SKREG-1's order (`administered_on`, `created_at`,
    `assessment_id`) (`SKILL_RATING_REVIEW_PAIR_OF_THIS_ATHLETE`);
  - the athlete is live (`deleted_at is null`);
  - the writer holds an active membership in this organization with role
    `reviewed_by_role`, on a live account (`SKILL_RATING_REVIEW_WRITER_OF_THIS_GYM`);
  - `reviewed_at := now()`.
- The guard reads `pilot.assessments`; it never writes it.

**Not checked in the database:** whether the pair is "went back" right now.
That is SKREG-1's rule; the server module (PR 2b) refuses a pair that
`listSkillRatingsWentBack` does not return at that moment, so the rule stays in
one place and is not restated in SQL.

**Migration:** `infra/azure/pilot_slice_postgres_skill_rating_pair_reviews_migration.sql`,
slug `skill-rating-pair-reviews`. Idempotent (if-not-exists, create-or-replace
guard, trigger dropped and created by name); no column, constraint, index or
trigger of an existing table is written (the two rating FKs do add Postgres's
own referential triggers on `pilot.assessments`: a rating delete takes its
reviews, a referenced key cannot change, `TRUNCATE pilot.assessments` needs
CASCADE); a precondition block refuses to run without
`pilot.assessments.administered_on` (assessment-protocols migration). Runner
`apps/web/scripts/pilot-apply-skill-rating-pair-reviews-migration.mjs`, shaped
as `pilot-apply-goal-links-migration.mjs`: declared write target, one
transaction, `set local lock_timeout`, then **`set local search_path to
pg_catalog` before the readiness read**, readiness comparing columns,
constraints, indexes, trigger (enabled `O`) and guard markers whole. I never
apply it; Overwatch does.

## 3. Who reads and writes

Exactly the assessments GET's roles: `coach`, `organization_admin`, `admin`,
after `requireRole` and `assertActorCanAccessAthlete`, in the principal's own
organization. The database adds the writer's live active membership check.
Athletes and families see nothing new: no athlete-, parent- or public-facing
route or screen reads this table, and it is added to
`PUBLIC_SURFACE_FORBIDDEN_TABLES` (`privacyTiers.ts`) as OUTCOME-1 did for its
table. No new route, no role, permission or gate change; the page keeps
`allowedRoles={['coach','admin']}`.

## 4. What marking reviewed does NOT do

It never writes, updates or deletes a `pilot.assessments` row; never changes
`findSkillRatingsWentBack`, its SQL, or what counts as "went back"; computes
nothing; no AI; no score, count or badge; no warning, gate or block. A reviewed
pair still shows (see question 1). A review is read only for a pair SKREG-1's
rule shows now: when a newer rating replaces the pair, the old marks stay
stored and are no longer shown with the new pair (they are about a different
pair). Every existing reader of skill ratings (SKREG1_PLAN.md section 2,
readers 1-10) is unchanged; this lane adds one read-only reader, the guard's
insert check (the two rows' athlete, protocol, version, type, scale and
order), which runs only when a review is written; the one SKREG-1 change is two added fields
(section 5, PR 2b, item 1).

## 5. What will be built: two PRs (size)

**PR SKREG-2a: storage only (this PR, after GO).**
1. The migration (section 2), about 150 lines.
2. The runner, about 160 lines.
3. Registrations (shared add-a-line files): `apps/web/package.json`
   (`pilot:apply-skill-rating-pair-reviews`,
   `test:migrations:skill-rating-pair-reviews`), `.github/workflows/apply-migrations.yml`
   (option list, `all` list, coverage list), `migrationDispatchCoverage.test.ts`
   (ordered after `assessment-protocols`), `privacyTiers.ts` and
   `privacyTiers.test.ts` (one line each). About 10 lines.
4. `apps/web/src/server/pilot/skillRatingPairReviews.pg.test.ts` (test).
5. This plan file.
About 320 changed lines outside tests (plan file not counted).

**PR SKREG-2b: the mark (new draft PR from a fresh branch off main after 2a merges).**
1. `skillRatingWentBack.ts`: `present` adds `assessment_id` to each side (2
   lines). No other change to that module.
2. New `apps/web/src/server/pilot/skillRatingPairReviews.ts` (about 130 lines):
   - `listSkillRatingPairReviews(organizationId, athleteId, pairs, viewerAccountId)`:
     one read of this athlete's review rows for the shown pairs, newest first;
     each entry `{ reviewed_by, reviewed_by_you, reviewed_at, note }`. Who:
     "you", else a name through `getStaffDisplayName` for an active member of
     this organization only (SKREG-1's own rule), else `raterRoleWord(role)`.
     No account id leaves the module.
   - `recordSkillRatingPairReview(writer, { athleteId, earlierAssessmentId,
     newerAssessmentId, note })`: note trimmed, at most 500; refuses (409) a
     pair `listSkillRatingsWentBack` does not return now; inserts one row.
3. `route.ts`: GET attaches `reviews` to each pair; if that read fails, pairs
   stand and `skill_rating_reviews_unavailable: true` is set (the mobility and
   went-back pattern). POST gains `kind: 'skill_rating_pair_review'` behind the
   same `requireRole` + `assertActorCanAccessAthlete`. About 35 lines.
4. `page.tsx` (Q1 = A, Jason 2026-12-09: the line stays in place, nothing
   moves when a coach marks one): under each pair, "Reviewed by {who} on {date}" with the note,
   earlier marks beneath ("earlier: ..."); a "Mark reviewed" button opening a
   short optional note field ("What do you make of it? For example a hard day,
   a different standard or a real change.") and Save; after a mark the button
   reads "Add another review". When reviews could not be read: "Could not load
   whether this was reviewed." and no button. 55px tap floor, design-system
   classes, no alert role, no colour state. Wording PROPOSED; Jason may change
   it. About 90 lines.
5. `apiRouteInventory.json`: notes on the GET and POST entries only.
6. Until Overwatch applies the migration in an environment, the reviews read
   fails there; the pairs still show and the page says "Could not load
   whether this was reviewed." (item 3's unavailable flag), and a POST
   answers 503 with no rating touched. Nothing else on the page changes.
7. Carried from SKREG-2a's reviews: the writer's role is `principal.role`
   unchanged (the membership's own role, `auth.ts` selects `om.role`; the
   guard matches it exactly, not through `roleEquals`); every lookup filters
   by `organization_id` as well as `review_id` (the key is per gym); and a pg
   case seeds ratings, calls `listSkillRatingsWentBack`, and writes a review
   for every pair it returns, so the guard is shown to admit each pair SKREG-1
   shows.
About 260 changed lines outside tests.

## 6. File allowlist

PR SKREG-2a:

| File | Kind |
|---|---|
| `infra/azure/pilot_slice_postgres_skill_rating_pair_reviews_migration.sql` | new migration |
| `apps/web/scripts/pilot-apply-skill-rating-pair-reviews-migration.mjs` | new runner |
| `apps/web/src/server/pilot/skillRatingPairReviews.pg.test.ts` | new test |
| `apps/web/package.json` | registration (2 lines) |
| `.github/workflows/apply-migrations.yml` | registration |
| `apps/web/src/server/pilot/migrationDispatchCoverage.test.ts` | registration (test) |
| `apps/web/src/server/pilot/privacyTiers.ts` | registration (1 line) |
| `apps/web/src/server/pilot/privacyTiers.test.ts` | registration (test) |
| `docs/current/SKREG2_PLAN.md` | this plan |

PR SKREG-2b:

| File | Kind |
|---|---|
| `apps/web/src/server/pilot/skillRatingWentBack.ts` | edit (2 lines) |
| `apps/web/src/server/pilot/skillRatingWentBack.test.ts` | test |
| `apps/web/src/server/pilot/skillRatingPairReviews.ts` | new |
| `apps/web/src/server/pilot/skillRatingPairReviews.test.ts` | new test |
| `apps/web/src/server/pilot/skillRatingPairReviews.pg.test.ts` | test (cases added) |
| `apps/web/app/api/pilot/coach/assessments/route.ts` | edit |
| `apps/web/app/api/pilot/coach/assessments/route.test.ts` | test |
| `apps/web/app/coach/assessments/page.tsx` | edit |
| `apps/web/app/coach/assessments/page.test.tsx` | test |
| `apps/web/src/server/pilot/apiRouteInventory.json` | registration, notes only |
| `docs/current/SKREG2_PLAN.md` | this plan (2b re-read, Q1 answer) |
| `apps/web/src/server/pilot/assessmentResults.pg.test.ts` | test: `assessment_id` on the one exact SKREG-1 pair (:454-460) only (OVERWATCH on #2516, c7538107690 = A) |

`infra/azure/` and `apps/web/src/server/pilot/` are migration-path prefixes in
`scripts/ci-classify-paths.mjs` (:148-149), so both PRs touch a path that runs
the pg suites; re-checked with `node scripts/ci-classify-paths.mjs
<changed-files>` before each push (AGENT_KERNEL.md). No new
`PG_SUITE_DEPENDENCIES` line is expected.

## 7. Named pass/fail tests

- **PR 2a:** `npm run test:migrations:skill-rating-pair-reviews`
  (`skillRatingPairReviews.pg.test.ts`): the runner applies and re-applies; the
  readiness read fails on a loosened table; a hand DELETE and every hand UPDATE
  are refused; deleting either rating, or purging the athlete, takes the rows;
  deleting the writer's account sets it null and the row stays; a pair from
  another athlete, another gym, two families, a non-rating row, a reversed
  order, a soft-deleted athlete, an inactive member or a role the writer does
  not hold is refused; no `pilot.assessments` row changes. A cloud container
  has no Postgres (AGENT_KERNEL.md), so this runs in CI's `test:migrations`
  job; I report its CI result, not a local run. (The organization FK also
  cascades, but `pilot.assessments`' own organization key does not, so a gym
  delete with ratings is refused before it reaches this table; the suite does
  not exercise it.)
- **PR 2b:** `cd apps/web && npx jest src/server/pilot/skillRatingPairReviews.test.ts`
  (run locally), plus `skillRatingWentBack.test.ts`, `route.test.ts` and
  `page.test.tsx`, and the pg cases in CI.

## 8. Routes, roles, migrations

- New route: NONE. PR 2b adds one POST kind and one GET field group on the
  existing `/api/pilot/coach/assessments`, behind its existing gate.
- Role, permission or gate change: NONE.
- Migration: `skill-rating-pair-reviews` (PR 2a), never applied by this lane.

## 9. Collisions

Open PRs checked with `gh api` on 2026-12-08: #2505 (FRUST-1a), #2479 (PMD-1),
#2408, #2364. Only #2505 shares files, and only the add-a-line registration
files (`package.json`, `apply-migrations.yml`, `migrationDispatchCoverage.test.ts`,
`privacyTiers.ts`, `privacyTiers.test.ts`): I merge origin/main in before READY
and keep both sides. No file of PMD-1, OUTCOME-1 or FRUST-1 is in either
allowlist.

For 2b, re-checked with `gh api` on 2026-12-09: open PRs #2479 (PMD-1), #2408
(FLOORCARD), #2364 (PUNCH-0) touch none of 2b's files. Only
`apiRouteInventory.json` is shared with other lanes (add-a-line); I merge
origin/main in before READY and keep both sides.

## 10. Questions

**ANSWERED: Jason, 2026-12-09, "A for both" (relayed by OVERWATCH on #2506,
2026-12-09T01:37Z). 2b builds A.**

**QUESTION FOR App Overwatch (design, the brief asks for it): where does a
reviewed line go?**
- **A (recommended): it stays where it is,** with "Reviewed by {who} on
  {date}" and the note under it, and "Add another review". The list is at most
  24 lines and every line keeps its meaning; nothing moves when a coach marks
  one, so a mark never reads as "dealt with and gone".
- B: reviewed lines move under a "Reviewed" sub-heading below the unreviewed
  ones, each still with who, when and note.
- C: reviewed lines fold behind a "Show reviewed (open)" control.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (grep `reviewed`,
`went back`, `regress`, `036a`, `CAP-F-009`), `docs/current/SKREG1_PLAN.md`,
`docs/research/` (grep `skill regression|CAP-F-009`), `W4_SIZING.md` (no
section), this lane's brief.

No other question: roles, storage, cascades, append-only and the note are
settled by the brief and 036a D1.
