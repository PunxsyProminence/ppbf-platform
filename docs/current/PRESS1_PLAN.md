# PRESS-1 plan: one measure, context by context, from controlled practice to live sparring (CAP-G-009)

Lane PRESS-1, started by App Overwatch on 2026-12-09 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Core capability CAP-G-009 "Pressure/contact breakdown", found PARTLY
by lane CONFIRM-XW (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:60`).

Read-only plan. Nothing is built before "OVERWATCH: GO". Every claim is labelled
OBSERVED (read in code at `origin/main` `6c55d7f`, with file:line), INFERRED or
UNVERIFIED. Paths are under `apps/web/` unless they start with `infra/` or `docs/`.

## 1. What already exists

### 1.1 The attempt record (what the view would read)

- `pilot.training_attempts` (`infra/azure/pilot_slice_postgres_training_attempts_migration.sql:27-52`):
  one row per attempt: `context_type`, `context_id` (free text, null allowed, :33),
  `metric_kind` (`reps`, `time_seconds`, `distance_m`, `load_kg`, `rounds`,
  `hold_seconds`), `direction` (`at_least` / `at_most`), `target_value`,
  `achieved_value`, `made` (null when there is no target), `note`, `attempted_at`.
  OBSERVED.
- Context vocabulary, nine values (`src/server/pilot/trainingAttempts.ts:40-42,54-57`):
  `session`, `drill_assignment`, `assessment`, `film_study`, `open_floor`,
  `technical_sparring`, `sparring_games`, `sparring_drills`, `open_sparring`
  (the four sparring ones added by `infra/azure/pilot_slice_postgres_sparring_attempt_contexts_migration.sql:1-9`). OBSERVED.
- Every reader reads `pilot.v_training_attempts_effective`
  (`infra/azure/pilot_slice_postgres_training_attempt_reviews_migration.sql:141-182`):
  the source fields plus `effective_target_value`, `effective_achieved_value`,
  `effective_made`; a current dispute nulls the effective values. A partly-done
  mark is a row in `pilot.training_attempt_partials` (`trainingAttempts.ts:30-35`). OBSERVED.
- **No attempt carries a skill, drill or technique.** The table has no such column
  (migration :27-52) and no screen sends `context_id`: the Attempt Log posts
  `athlete_id, metric_kind, context_type, target_value, achieved_value, note`
  (`app/coach/attempt-log/page.tsx:473-480`), the athlete's own log posts the same
  with `context_type` fixed to `open_floor` (`components/AthleteAttemptLog.tsx:38,197-203`);
  `sessionStartEnd.ts:16-18` records the same finding ("no screen records one today").
  OBSERVED. So "one skill" can only be read as **one measure** (`metric_kind`), the
  unit the Transfer Check already groups by (`src/server/pilot/falseProgress.ts:96-108`). INFERRED.

### 1.2 Where a level of pressure or contact is recorded today

Every record found that carries a level, and whether it is tied to an attempt:

| Record | What it holds | Tied to an attempt? |
|---|---|---|
| Attempt `context_type` | which of the nine contexts | yes: it is the attempt's own field |
| `pilot.session_run_athletes.contact_level` (`infra/azure/pilot_slice_postgres_session_run_contact_level_migration.sql:4-17`; written at `src/server/pilot/sessionRunAthletes.ts:538`) | one member's contact-ladder rung in one session run, null = not set | no: an attempt names no run (`context_id` never sent) |
| `pilot.session_script_runs.contact_level_reached` (same migration) | the session's own rung | no |
| `pilot.sparring_exposure.contact_stage`, `coach_observed_intensity` (light / moderate / firm / unclear), `coach_observed_head_contact`, `sparring_type` (`infra/azure/pilot_slice_postgres_sparring_exposure_contact_stage_migration.sql:1-16`; `..._sparring_exposure_and_load_migration.sql`) | one sparring segment | no: a segment links to an activity, an attempt does not |
| `drill_library.contact_level`, `drill_scale_levels.contact_level` + scale level A/B/C (`src/server/pilot/contentImport/vocabularies.ts:37-55,69-79`) | the drill's planned rung | no: an attempt names no drill |
| `workout_issue_steps` / `session_script_blocks` contact and scale level (`vocabularies.ts:45-51,72-77`) | a planned step | no |
| Athlete's own sparring log, contact level 0-3 (`app/athlete/dashboard/sparring/page.tsx:19-20,114-116`) | a self-report observation | no |

OBSERVED for each row's file. Conclusion: **no existing record ties a level of
pressure or contact to an attempt beyond its context.** Matching by day (the same
athlete's session mark or sparring segment on the same gym day) would be a guess,
not a link: a day can hold several runs and segments. So this plan reads the
contexts alone, and a new field goes to Jason (Q2 below).

### 1.3 What the contexts alone honestly support as "steps"

- Two classes, already in code: controlled = `session`, `drill_assignment`,
  `assessment`; live = the four sparring contexts (`falseProgress.ts:20-21`).
  `open_floor` and `film_study` are in neither, on purpose (`falseProgress.ts:11-15`).
  The rise from controlled practice to live sparring is the comparison the
  Transfer Check exists for (`falseProgress.ts:3-9`). OBSERVED.
- Inside live: one code comment places `sparring_drills` below the other three
  ("set drills are the nearest of these to conditioned contact, below sparring",
  `trainingAttempts.ts:57-63`, lane P22b, an Overwatch answer, not a Jason ruling).
  No record or ruling orders `technical_sparring`, `sparring_games` and
  `open_sparring` against each other. Searched: `docs/current/OWNER_DECISIONS.md`
  on main for "sparring_drills", "sparring drills", "technical_sparring",
  "sparring_games", "pressure", "CAP-G-009"; none orders them. OBSERVED (search).
  Hence Q1.

### 1.4 Every reader of the record type this view reuses

`pilot.training_attempts` / `pilot.v_training_attempts_effective` are read by (grep
over `src/ app/ lib/ components/`, tests excluded): `trainingAttempts.ts`,
`falseProgress.ts` (Transfer Check, and through it `athleteIntelligence.ts:52,173`),
`sessionStartEnd.ts`, `athleteDrillExposure.ts:231`, `blockReview.ts:313`,
`interventionEvidence.ts:120`, `sessionAutoClose.ts:154`,
`independentExecutions.ts:174,296`, `behaviourObservations.ts:445`,
`progressionSuggestions.ts` (comment :593). OBSERVED. **None is edited.** The new
module imports `CONTROLLED_CONTEXTS` and `LIVE_CONTEXTS` from `falseProgress.ts`
read-only (as `sessionStartEnd.ts` imports `MIN_ATTEMPTS_PER_SIDE`), so the classes
cannot drift; Transfer Check's `not_transferring`, the Attempt Log, recovery after
a miss (`src/lib/attemptRecovery.ts`) and start-and-end keep their code unchanged.

## 2. What an entry holds, and its words

For one athlete, one measure, a period of 30, 60 or 90 days (default 60, the
Transfer Check's window, `falseProgress.ts:23`):

- **Step 1, "Controlled practice"**: one line each for Session, Drill assignment,
  Assessment.
- **Step 2, "Live sparring"**: one line each for the four sparring contexts, in
  the order Q1 decides.
- Each line, values as recorded (effective, BASE-06):
  `Sparring drills · 7 attempts · with a target: 4 met, 2 missed · 1 partly done ·
  0 without a target · 1 disputed, left out`, then the attempts newest first (at
  most 10 shown, "and N more"): `12 / 15 reps · missed · 2026-12-02`; a time reads
  `48 / 45 s · missed`, each attempt carrying its own stored direction (one measure
  can hold both, so the page never states one direction for a whole measure).
- Under each step: "This step rests on N attempts."
- One line under both: "N attempts in open floor or film study are not placed on a
  step (the Transfer Check leaves them out the same way)."
- Caption: "What was recorded in each context, step by step. It says what was
  recorded, not why. It is not a score and says nothing about the athlete."
- Nothing compares the steps: no rate, percentage, difference, arrow, colour
  state, verdict or label ("breaks under pressure" or any like it never appears).
  An empty line reads "No attempts recorded here in this period", never 0 of 0 as
  a result. No AI.
- If more than 2000 attempts of this measure exist in the period, the page says
  "Only the newest 2000 attempts were read." (`read_limit_hit`).
- The period is the Transfer Check's own rolling window (now minus N days), so a
  step's met and missed counts are the counts that check flags from.

## 3. Who reads and who writes

- **Reads:** staff roles that already read one athlete's attempts through the
  Transfer Check and start-and-end: `coach`, `organization_admin`, `admin`, with
  the same gates, `requirePrincipal` + `requireRole` + `assertActorCanAccessAthlete`
  (`app/api/pilot/coach/transfer-check/route.ts:22-33`,
  `app/api/pilot/coach/session-start-end/route.ts:24-34`). Organization always the
  caller's own (`principal.organizationId`); SQL bound to `organization_id = $1 and
  athlete_id = $2`. No new reader role.
- **Athletes and families:** nothing new; no path.
- **Writes:** none. No table, no column, no migration. The answer selects only
  `attempted_at, context_type, metric_kind, direction, effective_target_value,
  effective_achieved_value, effective_made` and a partly-done flag: no note,
  review reason, partial text, recorder, attempt id, account id or name.

## 4. What will be built (two PRs, under 3)

**PRESS-1a (server):**
- `src/server/pilot/pressureContactSteps.ts` (new): two reads of
  `pilot.v_training_attempts_effective` for one athlete over the period (the
  measures with their counts; then one measure's attempts); pure grouping into the
  two steps and their lines; returns `{ days, measures, metric_kind, context_order,
  steps, not_placed, not_placed_disputed, read_limit_hit }`, direction on each attempt
  (`measures`: the measures this athlete has attempts in for the period, with
  counts, for the picker).
- `app/api/pilot/coach/pressure-contact-steps/route.ts` (new):
  `GET /api/pilot/coach/pressure-contact-steps?athlete_id=&metric_kind=&days=30|60|90`.
- `src/server/pilot/apiRouteInventory.json`: one entry (shared add-a-line file).
- Tests: `app/api/pilot/coach/pressure-contact-steps/route.test.ts`.

**PRESS-1b (page), a new draft PR after 1a merges (branch restarted from
origin/main under the same name):**
- `app/coach/pressure-contact-steps/page.tsx` (new), label "Practice to Live",
  `RoleSessionGate` coach/admin as the Transfer Check page; athlete picker, measure
  picker, period picker; the entries of section 2.
- Navigation add-a-line files: one entry in `components/buildingMap.ts` after
  Transfer Check (:564), the path in `components/roomPlaces.ts` (:127 floor list),
  and the path in any nav test list its checks require
  (`components/backLinksNeverBounce.test.ts`, `src/design/kioskTapFloor.test.tsx`).
- Test: `app/coach/pressure-contact-steps/page.test.tsx`.
- Not on `app/coach/transfer-check/page.tsx` (FATIGUE-1b holds it); a link from it
  is a later step.

## 5. File allowlist

- 1a: `apps/web/src/server/pilot/pressureContactSteps.ts`,
  `apps/web/app/api/pilot/coach/pressure-contact-steps/route.ts`,
  `apps/web/app/api/pilot/coach/pressure-contact-steps/route.test.ts`,
  `apps/web/src/server/pilot/apiRouteInventory.json`, `docs/current/PRESS1_PLAN.md`.
- 1b: `apps/web/app/coach/pressure-contact-steps/page.tsx`,
  `apps/web/app/coach/pressure-contact-steps/page.test.tsx`,
  `apps/web/components/buildingMap.ts`, `apps/web/components/roomPlaces.ts`,
  `apps/web/components/backLinksNeverBounce.test.ts`,
  `apps/web/src/design/kioskTapFloor.test.tsx`, `docs/current/PRESS1_PLAN.md`.

## 6. Named tests

- 1a: `cd apps/web && npx jest app/api/pilot/coach/pressure-contact-steps/route.test.ts`.
  Cases: athlete and parent roles refused before any read; access refusal
  (other gym's or unknown athlete) refused before any read; SQL bound to the
  principal's organization and the asked athlete; grouping into the two steps;
  open floor and film study counted as not placed; disputed left out and counted;
  partly done neither met nor missed; at_most measure keeps its stored verdict;
  answer carries no note, id or name; bad `days` / `metric_kind` refused. Each
  guard watched red under a mutation before READY.
- 1b: `cd apps/web && npx jest app/coach/pressure-contact-steps` plus the nav suites
  (`components/buildingMap.test.ts`, `components/buildingMapDoorGate.test.ts`,
  `components/backLinksNeverBounce.test.ts`).

## 7. Size

INFERRED estimates, lines outside tests: 1a about 270 (module ~190, route ~50,
inventory 30); 1b about 240 (page ~230, nav ~6). Each under 400.

## 8. Routes, roles, migrations

- New route: `GET /api/pilot/coach/pressure-contact-steps`, roles `coach`,
  `organization_admin`, `admin`; gates as section 3. No other route changes.
- No role or gate change anywhere. No migration (`MIGRATIONS: NONE`). No new table.
- No warning, gate, block, ranking or cross-athlete read.

## 9. Collisions (file lists of open PRs read over REST, 2026-12-09T14:47Z)

#2522 ATHL-1, #2479 PMD-1, #2408 FLOORCARD, #2364 PUNCH-0: plan docs only, no
overlap. #2521 CONSTR-1: `apiRouteInventory.json`, `buildingMap.ts`,
`roomPlaces.ts`, the shared add-a-line files (merge origin/main in before READY,
keep both sides). FATIGUE-1b and BARRIER-1b are restarting and not yet open: their
named files are `app/coach/transfer-check/page.tsx` (not touched here) and the nav
files (add-a-line).

## 10. Questions, answered

QUESTION FOR Jason Q1 (order inside live sparring) and Q2 (a new contact-level
field on an attempt) were asked in the PR body. Jason, 2026-12-09, verbatim, as
relayed by OVERWATCH on #2523 (comment 7556255727): *"A and A"*.

- **Q1 = A:** no order claimed inside a step. The four sparring contexts show in
  the Attempt Log's list order, and the page says that is list order, not a
  contact order.
- **Q2 = A:** no per-attempt contact level now. The view reads the attempt
  context only.

The same comment extends the GO to PRESS-1b exactly as planned: the page "Practice to
Live" at `/coach/pressure-contact-steps`, the `buildingMap.ts` and `roomPlaces.ts`
lines, and the nav test lists named, as a NEW draft PR from origin/main after
1a merges. `buildingMap.ts` and `roomPlaces.ts` are shared with BARRIER-1b #2525
and CONSTR-1 #2521: merge origin/main in before READY and keep both sides.

## 11. Build state

- **GO:** "OVERWATCH: GO for PRESS-1a (server half) as planned at ec1da633" (PR
  #2523 comment 7555538164), built on the A answers. It also asked for a
  `.pg.test.ts` that runs the SQL against the real
  `pilot.v_training_attempts_effective` view before READY. So 1a's allowlist adds
  `apps/web/src/server/pilot/pressureContactSteps.pg.test.ts` and its one
  `test:migrations:pressure-contact-steps` line in `apps/web/package.json` (a
  shared add-a-line file; `scripts/run-migration-suites.mjs` finds a pg suite only
  through that script line). `scripts/ci-classify-paths.mjs` needs no line: it
  already sends `apps/web/src/server/pilot/` and `apps/web/app/api/` to the pg job.
- **1b** had to wait for Jason's answers to Q1 and Q2 (OVERWATCH, same comment). Both are now answered A (section 10), and 1b has its GO, to start after 1a merges.
- **Reviews** (two fresh-context subagents, on `417647f`): nothing blocking; every
  finding fixed or answered in the PR (window now the Transfer Check's exactly, the
  read-limit flag renamed and exact, pg cases added for a linked guardian, a
  same-id partly-done mark in another gym, the period edges and equality with the
  Transfer Check's counts).

## 12. PRESS-1b build state

- **Branch.** After 1a merged (`0b8d925`, OVERWATCH comment 7559419992), the branch restarted from origin/main under the same name, and 1b opens as a new draft PR.
- **One file beyond section 5's 1b list.** `apps/web/app/coach/pressure-contact-steps/layout.tsx` (10 lines) wraps the page in `KioskSurface`. `src/design/kioskTapFloor.test.tsx` requires this for every page on its floor list, and floor pages keep the 55px tap floor (CLOUD_LANE_RULES). The Transfer Check page has the same layout.
- **Wording changed from section 2.** An attempt reads `12 reps, target at least 15 reps · missed · 2026-12-02` instead of `12 / 15 reps · missed`, because it states each attempt's own direction ("at most" for a time). Values show as stored, unrounded. The picker counts say "all contexts", because they include disputed and not-placed attempts.
- **Reviews.** Two fresh-context reviewers found nothing blocking; their findings are fixed or answered in the 1b PR.
