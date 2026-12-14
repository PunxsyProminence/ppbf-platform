# COHORT-1 plan: a coach records and withdraws an athlete's sign-off into a cohort (25F-F2)

Read-only plan. No code changes until "OVERWATCH: GO". Brief: lane COHORT-1, App Overwatch, 2026-12-11, from REVIEW-3P round 25.

## Finding, checked at origin/main 322eeff (none of the cited files changed since 3cd90091)

- **25F-F2: CONFIRMED (OBSERVED).**
  - `apps/web/app/coach/cohorts/page.tsx:366-370` shows "Still needs a coach to sign off before this room." whenever `fit.eligible && fit.requires_coach_approval`. Nothing on the page or in any route records a sign-off.
  - `apps/web/src/server/pilot/competenceCohorts.ts:193-194` describes `requires_coach_approval`: "the cohort still needs a coach to sign off even though the rules pass". `:322-330` copies the cohort's flag into the fit and nothing else. The module is read-only (header, `:11-13`), and `getAthleteCohortReport` (`:349-395`) writes nothing.
  - `apps/web/src/server/pilot/contentImport/specs/competence.ts:118` says "A coach must approve each athlete into the cohort." The default is true (`blankDefault: 'true'`), and the migration (`infra/azure/pilot_slice_postgres_competence_cohorts_migration.sql:126`) says `requires_coach_approval boolean not null default true`. `pilot_cohortdef_contact_gate` (`:139-141`) forces it true for any contact above light technical.
  - A search of `infra/azure/*.sql`, `apps/web/src` and `apps/web/app` found no table, column or route that stores an approval of an athlete into a cohort. Searched for: cohort_approval, cohort_signoff, cohort_sign_off, approved_into, cohort_membership and coach_approval. The only hits are the definition flag above and its tests.
- Not already fixed at origin/main.

## Where it is stored: a new table (needs a migration)

There is no existing column for this. `cohort_definitions` is a rule, not a roster (migration `:104-106`). `athlete_competence` is per-domain levels. The new table is `pilot.cohort_signoffs`, in `infra/azure/pilot_slice_postgres_cohort_signoffs_migration.sql`:

- `organization_id` text not null, references `pilot.organizations` on delete cascade.
- `signoff_id` text not null. The primary key is (`organization_id`, `signoff_id`).
- `athlete_id` text not null. The foreign key (`organization_id`, `athlete_id`) references `pilot.athletes` **on delete cascade**. The retention purge is a bare `delete from pilot.athletes` (`apps/web/scripts/pilot-cleanup-deleted-data.mjs:1654`).
- `cohort_id` text not null. The foreign key (`organization_id`, `cohort_id`) references `pilot.cohort_definitions` (no action). Nothing deletes a cohort definition: retiring one is `active_flag`, and the import edits in place (D6).
- Who and when the sign-off was recorded:
  - `signed_off_by_account_id` text not null, references `pilot.accounts`. Accounts are retired, not deleted, which is the same as `athlete_competence.assessed_by_account_id`.
  - `signed_off_by_role` text not null.
  - `signed_off_at` timestamptz not null default now().
- Who and when it was withdrawn, all null until a withdraw:
  - `withdrawn_by_account_id`, references `pilot.accounts`.
  - `withdrawn_by_role`.
  - `withdrawn_at`.
  - A check holds that the three withdraw fields are all null or all set.
- A partial unique index on (`organization_id`, `athlete_id`, `cohort_id`) where `withdrawn_at is null`. At most one live sign-off per athlete per room.
- **History, in place (D6).** A withdraw sets the three withdraw fields on the live row and deletes nothing. Signing off again later inserts a new row, so every sign-off and withdraw stays readable.
- No note column. Who and when is what the brief asks for, and leaving out free text keeps a child's record smaller.

Runner: `apps/web/scripts/pilot-apply-cohort-signoffs-migration.mjs`, copying the SPAR-3 pattern:
- `lock_timeout` 10s.
- One transaction.
- `set local search_path to pg_catalog` before the readiness read.
- The readiness read checks the table, the columns, the check and the partial index from the catalog.

It is registered in `apps/web/package.json` (`pilot:apply-cohort-signoffs` and `test:migrations:cohort-signoffs`) and in `.github/workflows/apply-migrations.yml`: the choice list, plus the `all` list and the list-check line, appended last. That puts it after `competence-cohorts`. One ordering line goes in `migrationDispatchCoverage.test.ts`: `cohort-signoffs` after `competence-cohorts` and `multiorg`. I never apply it.

## Who may record and withdraw

- **A coach of the athlete's gym, or an organization admin** (`admin` / `organization_admin`). This is the same set and the same guard as setting a level, `competenceWrite.ts:88-98`:
  - the role check first;
  - then `assertActorCanAccessAthlete`, which admits any coach of the athlete's own gym since issue #1480 and refuses another gym's athlete;
  - athletes and parents are refused before the guard.
- **Withdraw** is open to the same people, not only the one who signed. "Can be withdrawn the same way" is in the brief's ruling.
- The organization always comes from the session, never from the body.

**Record is refused, nothing written, when:**
- the cohort is not an active cohort of this gym;
- the cohort has `requires_coach_approval` false, so there is nothing to sign;
- the athlete does not currently fit the room's rules.

The last rule follows the screen. "Still needs a coach to sign off" shows only on an eligible room (`page.tsx:366`). A sign-off is approval on top of the rules, not instead of them.

Recording again while a live sign-off exists writes nothing (`changed: false`). Withdrawing when none is live writes nothing (`changed: false`).

**Under one transaction.** The writer locks the athlete row `for no key update` and re-checks that it is not deleted, the same lock the level writer takes (`competenceWrite.ts:112-120`). Level writes for that athlete therefore cannot interleave. It then re-reads the cohort, levels, tenure and date of birth on the same client and re-runs `evaluateCohortFit` before inserting.

**Audit.** One `pilot.audit_events` row on the same client, so it commits or rolls back with the write. It uses the existing vocabulary, so the audit event types do not change:
- Record: `create`, entity `cohort_signoff`, details `{ athlete_id, cohort_id }`.
- Withdraw: `update`, entity `cohort_signoff`, details `{ athlete_id, cohort_id, action: 'withdrawn' }`.

## What it does not change (rules that stay)

- **Who sees cohorts is unchanged.**
  - The page gate `RoleSessionGate allowedRoles={['coach','admin']}` (`page.tsx:465`) is unchanged.
  - The route's GET without `athlete_id` (any signed-in role: ladder and rules only) is unchanged and returns no sign-offs.
  - Sign-offs appear only inside the per-athlete report: staff roles plus `assertActorCanAccessAthlete`, `route.ts:43-45`.
- **The adult's view is unchanged.** `adultPathway.ts` imports only `ageOnGymDay` and `gymToday` from this module (`adultPathway.ts:15`).
- **Nothing else reads a sign-off.** `getAthleteCohortReport` is called only by the competence-cohorts route (a search of `app`, `src` and `components` at 322eeff). So no session, sparring or contact check starts refusing because of it. There is no new gate and no new warning.
- **A sign-off never overrides the rules.** If an athlete later drops out of a room's rules, the room still reads "Not yet" with its reasons. The sign-off stays on record and can be withdrawn.
- Levels stay coach-set by hand (Q6). No AI is involved, and `privacyTiers.ts` is not touched (`athlete_competence` is not listed there either).

## What the screen shows (PR b)

A room that fits and needs approval, with no live sign-off:
- "Still needs a coach to sign off before this room."
- A button: **"Sign off for this room"** / "Signing off…".

A room with a live sign-off:
- "Signed off by <staff name> on <gym day>." The "Still needs…" line is gone.
- A button: **"Withdraw sign-off"** / "Withdrawing…".
- The name uses the existing `staffDisplayNameFor` (`src/shared/coachDisplayName.ts:99`) and falls back to "a coach".

A room with a live sign-off that no longer fits:
- "Not yet" and its reasons, as today.
- Plus "Signed off by <name> on <gym day>, but the rules above no longer pass."
- The Withdraw button.

Errors:
- 403: "You can only sign off athletes in your gym."
- Anything else: "That sign-off could not be saved."

The rooms refresh from the returned report. Changing the athlete clears any message, the same as the level form (`page.tsx:77-86`). This adds a control, "Sign off for this room" / "Withdraw sign-off"; nothing is removed.

## PR split, allowlist and size

**PR a: storage and server** (this PR, after GO). About 370 changed lines outside tests.
- `infra/azure/pilot_slice_postgres_cohort_signoffs_migration.sql` (new).
- `apps/web/scripts/pilot-apply-cohort-signoffs-migration.mjs` (new).
- `apps/web/src/server/pilot/competenceCohorts.ts`. Its header changes from "READ-ONLY MODULE" to "reads, plus the cohort sign-off writer". It gains:
  - `recordCohortSignoff` and `withdrawCohortSignoff`;
  - the live sign-off read;
  - `CohortFit.signoff` (null or `{ signoff_id, signed_off_at, signed_off_by_name }`), filled by `getAthleteCohortReport`. `evaluateCohortFit` stays pure and leaves it null.
- Shared add-a-line files: `apps/web/package.json`, `.github/workflows/apply-migrations.yml` and `apps/web/src/server/pilot/migrationDispatchCoverage.test.ts`. SCHED-1 #2597 and REDATE-1 #2619 also add lines there, so origin/main is merged in before READY.
- Tests: `apps/web/src/server/pilot/cohortSignoffs.pg.test.ts` (new) and the runner's `.test.ts` (new).

**PR b: route and screen** (its own draft PR, plan and GO after PR a merges). About 240 lines outside tests.
- One new route, `apps/web/app/api/pilot/competence-cohorts/signoffs/route.ts`:
  - **POST** `{ athlete_id, cohort_id }` records.
  - **PATCH** `{ athlete_id, cohort_id }` withdraws.
  - The gate on each is `requirePrincipal` + `requireRole(['coach','admin','organization_admin'])` before the body is read, then the writer's own role check and `assertActorCanAccessAthlete`.
  - Each returns `{ result, report }`.
- The existing competence-cohorts route is not changed.
- Two entries in `apiRouteInventory.json` (shared; merge main before READY).
- `apps/web/app/coach/cohorts/page.tsx`.
- Tests: the route's `route.test.ts` (new) and `apps/web/app/coach/cohorts/page.test.tsx`.

**Collision check** (open PRs listed with `gh api` at 322eeff): no open PR touches any of these files other than the three shared registration files and `apiRouteInventory.json` (#2597, #2602, #2609, #2619).

## Tests and negative control

**PR a named test:** `cd apps/web && npm run test:migrations:cohort-signoffs`. It runs embedded Postgres, which works in this container: `test:migrations:competence-cohorts` ran 16/16 here at 322eeff. Cases:
1. The migration applies and re-applies cleanly. The runner refuses when the index is missing.
2. The partial index rejects a second live sign-off, and the check rejects a half-withdrawn row.
3. A coach records a sign-off for an eligible athlete in an approval room. Result: one row with who, role and when; one `create` audit row; the report's fit carries the sign-off.
4. Recording again writes nothing.
5. Each refusal writes no row and no audit row:
   - the athlete does not fit;
   - the room needs no approval;
   - the room is inactive or unknown;
   - another gym's athlete;
   - parent and athlete roles;
   - a deleted athlete.
6. An org admin records; another gym's admin is refused.
7. Withdraw keeps the row with who and when, writes one `update` audit row, and clears the report. Withdrawing again writes nothing. Signing off again makes a second row, so the history holds two.
8. Deleting the athlete removes their sign-offs.

**PR a negative control:** the same suite run against origin/main's source must fail. The table, the runner and the functions are missing. The result goes in the PR.

PR b names its own test (route test plus page test) in its own plan.

## Rulings and questions

Checked, not answered in: `docs/current/OWNER_DECISIONS.md`, searched for cohort, sign-off, requires_coach_approval, Q6 and D6. Q6 (OD section 6: "A coach sets it by hand") and D6 ("In place + history") are followed above. No ruling covers recording a cohort sign-off beyond this brief's Overwatch ruling. Also checked `docs/current/CLOUD_LANE_RULES.md`, `docs/research/` and this brief. `docs/content-review/w4-sizing/W4_SIZING.md` has no COHORT-1 section (no "cohort" in it).

Nothing conflicts and there is no open question. Two choices above are mine, inside the ruling's words; Overwatch can change either at GO:
- sign-off only on a room that currently fits;
- withdraw open to any coach or admin of the gym, not only the signer.

Out of scope: 25F-F1 (editing a cohort's name or level range; held for Jason) and 25F-F3 to F5 (what the adult sees).
