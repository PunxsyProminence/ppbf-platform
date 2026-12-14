# CAPDEL plan: a delete that a composite `ON DELETE SET NULL` key blocks

Lane CAPDEL (local build lane on Jason's PC, started by App Overwatch on Jason's
word, 2026-12-04: "Yes, start it", then "just run it here on the pc"). Plan only.
Nothing is built until `OVERWATCH: GO`.

Facts below were re-read on main `c99ea1bf25db9c1f66f7b518bd76a886ffd79d46`.
Labels: OBSERVED (read in code or a tool's output, cited), INFERRED, UNVERIFIED.

> **Narrowed after GO (2026-12-04).** Rows 1-2 are not fixed by the build PR
> (#2440); rows 3-7 are. The minors'-data reviewer found that a null
> `capture_take_id` is what marks a video as Film Study media
> (`apps/web/src/server/pilot/videoDestination.ts:18-21,58`), so scoping keys
> 1-2 would turn a deleted take's teaching footage into Film Study media,
> against OD-2026-09-28-006 ruling 1. The lane posted CONFLICT (comment
> 7421546377); App Overwatch answered A (comment 7421660737): the two video
> keys stay whole-key (the delete keeps failing, the safe way), the static
> guard lists them KNOWN_OPEN, and the follow-up is the
> `docs/current/ACTIVE_WORK.md` row "CAPDEL rows 1-2" (a Teach Shadow marker
> that survives the delete, then re-scope; OD-2026-09-30-002 rules out
> CASCADE). The rest of this plan is kept as GO'd; where it says "seven", the
> build ships five.

## 1. The defect

*Plain English: when a take or a filming session is deleted, the database tries
to blank out the gym on every video that pointed at it, the gym can never be
blank, so the whole delete is refused.*

- OBSERVED. `infra/azure/pilot_slice_postgres_capture_sessions_migration.sql:181-185`
  and `:194-198` add `video_sessions_recording_session_fk`
  `(organization_id, recording_session_id)` and `video_sessions_capture_take_fk`
  `(organization_id, capture_take_id)`, both `on delete set null` with no column
  list. PostgreSQL then sets every column of the key to NULL, `organization_id`
  included, and that column is NOT NULL, so the delete fails with 23502.
- OBSERVED. The header just above (`:169-173`) says deleting a recording session
  "must never be blocked" by the footage.
- OBSERVED. A recording session's delete cascades to its takes
  (`capture_takes_recording_session_fk`, `:92-95`), so both video keys fire on a
  session delete, and the take key alone fires on a take delete.
- REPORTED by lane PUNCH-1 (#2390, comment 7420099846): both of its 7a reviewers
  reproduced the failure on the schema with and without 7a.
- OBSERVED. No app code deletes a recording session or a take today
  (`git grep "delete from pilot.recording_sessions"` / `capture_takes` over
  `apps/web`, tests excluded: no hit). The failure is therefore any delete:
  an operator removing a minor's take, a future delete route, a future purge.
- Same failure already written down twice in this repo:
  `pilot_slice_postgres_coach_development_migration.sql:126-135` (removed before
  merge) and `pilot_slice_postgres_waiver_parent_fk_migration.sql:4-11` (#871,
  fixed).

## 2. The fix

*Plain English: tell the database to blank only the pointer column, not the gym.*

`ON DELETE SET NULL (<pointer column>)`, the column-list form (PostgreSQL 15 or
later). The key keeps every column, so a video in one gym still cannot name a
take in another gym; only the delete action changes. The repo already uses this
form eight times (OBSERVED): `bout_records_migration.sql:127-129`,
`gym_tvs_migration.sql:61-63`, `scheduler_class_plan_migration.sql:95-97`,
`session_run_class_migration.sql:115-117` and `:164-166`,
`video_clip_tags_sparring_link_migration.sql:70-72`,
`calibration_received_punch_migration.sql:159-161`,
`waiver_parent_fk_migration.sql:83-85`.

PostgreSQL version:
- OBSERVED today with `gh run view --log`: apply-migrations runs 37232770353
  (2026-10-04T20:39:59Z) and 37249642815 (2026-10-05T01:01:57Z) both print
  `server_version_num: 160015` (PostgreSQL 16.15). That they are production and
  staging is REPORTED (`video_clip_tags_sparring_link_migration.sql:28-30`,
  Overwatch's technical note under OD-2026-10-05-004, `OWNER_DECISIONS.md:11789-11794`).
- OBSERVED. The pg suites run embedded PostgreSQL 18.4 (`apps/web/package.json:822`).
- The migration still refuses by name below 150000, as the four column-list
  migrations above do.

PostgreSQL has no `ALTER CONSTRAINT` that changes a delete action, so each key is
dropped and re-added in the same transaction, under its existing name.

## 3. Every key in the repo with the same shape

Search: a Python scan of every tracked `.sql/.mjs/.ts/.js` file for
`foreign key (<2 or more columns>) references ... on delete set null|default`,
noting whether a column list follows; cross-checked with an awk pass over
`infra/*.sql` (every `on delete set null` line without `(`, with a multi-column
`foreign key`/`references` in the 6 lines above). The awk pass found one extra
line, `athlete_reached_out_marks_migration.sql:109`, a single-column key (false
positive). Test files hold fixtures only (`schedulerClassPlanMigration`,
`sessionRunClassMigration`, `videoClipTagsSparringLink` .pg.test.ts build the
broken shape on purpose to test refusals).

Whole-key composite `SET NULL` keys in `infra/azure` (OBSERVED, file:line of the
`foreign key` line):

| # | Constraint | Where | Key -> target | NOT NULL columns it would null | Delete path that reaches it | This lane |
|---|---|---|---|---|---|---|
| 1 | `video_sessions_recording_session_fk` | `capture_sessions_migration.sql:183` | `(organization_id, recording_session_id)` -> `pilot.recording_sessions` | `organization_id` | a session delete (none in app code today) | **left open** (narrowed after GO, note at top) |
| 2 | `video_sessions_capture_take_fk` | `capture_sessions_migration.sql:196` | `(organization_id, capture_take_id)` -> `pilot.capture_takes` | `organization_id` | a take delete, or a session delete through its cascade | **left open** (narrowed after GO, note at top) |
| 3 | `pilot_intervention_executions_decision_fk` | `intervention_executions_migration.sql:91` | `(organization_id, decision_id)` -> `pilot.shadow_decisions` | `organization_id` | a decision is deleted by cascade from its athlete (`shadow_decision_loop_migration.sql:68-69`) or from the deciding coach's account (`:61`) | **fixes** (recommended, Q1) |
| 4 | `pilot_intervention_executions_session_run_fk` | `intervention_executions_migration.sql:94` | `(organization_id, session_run_id)` -> `pilot.session_script_runs` | `organization_id` | a run is deleted by cascade from its session script (`session_scripts_migration.sql:150`) | **fixes** (recommended, Q1) |
| 5 | `pilot_recognitions_standard_fk` | `behavior_standards_migration.sql:69` | `(organization_id, standard_id)` -> `pilot.behavior_standards` | `organization_id` | a standard delete (none in app code; standards carry `active`) | **fixes** (recommended, Q1) |
| 6 | `pilot_calibration_events_counter_fk` | `calibration_annotations_migration.sql:302` | `(organization_id, annotation_set_id, counter_against_event_id)` -> `pilot.calibration_annotation_events` | `organization_id`, `annotation_set_id` | the annotator deletes an event another event counters: `deleteAnnotationEvent`, `calibration/annotations.ts:1241,1247`, and the replace path in `app/api/pilot/calibration/events/route.ts` | **fixes** (recommended, Q1) |
| 7 | `pilot_calibration_events_defends_fk` | `calibration_annotations_migration.sql:306` | `(organization_id, annotation_set_id, defends_against_event_id)` -> same | same | same, for a defence | **fixes** (recommended, Q1) |
| - | `pilot_waivers_parent_fk` | `guardian_media_consent_migration.sql:69` | `(organization_id, parent_id)` -> `pilot.parents` | - | - | already fixed by `waiver_parent_fk_migration.sql:57-88` (#871); not touched |

Notes on rows 3 to 7:
- Row 3, INFERRED, UNVERIFIED: an athlete purge (`scripts/pilot-cleanup-deleted-data.mjs:1654`)
  deletes the athlete's decisions and executions by two cascades. If the decision
  cascade runs first, its SET NULL reaches an execution that is not yet deleted
  and the purge raises 23502. Which cascade fires first is not knowable from the
  source. The build's first test decides it; either way the fix removes the risk.
- Rows 6 and 7, OBSERVED as code, failure UNVERIFIED: the route comment
  (`events/route.ts:221-224`) says these keys are ON DELETE SET NULL "so any
  relationship another event pointed AT the edited one ... is cleared"; on main
  the delete instead raises 23502. The calibration freeze-old-parent header
  records the same (`calibration_events_freeze_old_parent_migration.sql:24-31`).
  RPUNCH reported it as untested (`ACTIVE_WORK.md:237`, follow-up (a)).
  After the fix the comment becomes true; no app code or copy changes.
- Rows 6 and 7 differ from 1 to 5: `pilot.calibration_annotation_events` carries
  five triggers (`calibration_annotations_migration.sql:404-405`,
  `calibration_body_point_rules_migration.sql:256`,
  `calibration_body_points_migration.sql:478`,
  `calibration_events_freeze_old_parent_migration.sql:67`,
  `calibration_received_punch_migration.sql:268`), and the SET NULL becomes an
  UPDATE that runs through them. The tables of rows 1 to 5 carry none (OBSERVED,
  grep of `create trigger ... on pilot.<table>` over `infra/azure`). Tests for
  rows 6 and 7 cover an in-progress set (delete succeeds, link cleared) and the
  four deletions `calibrationEventsFreezeOldParent.pg.test.ts` already proves
  (still succeed).

## 4. The build: one migration, one PR

Slug `composite-set-null-scope`. Files, copying the newest migration-only PR
(#2419, FLOORCARD FC-2a, `dc98b5a6d`) file for file:

| File | What | Est. lines |
|---|---|---|
| `infra/azure/pilot_slice_postgres_composite_set_null_scope_migration.sql` | header; PG15 guard; per key: drop only if the key is still whole-key (`confdeltype = 'n' and confdelsetcols is null`), add under the same name if absent, `comment on constraint` inside the add branch | ~200 |
| `apps/web/scripts/pilot-apply-composite-set-null-scope-migration.mjs` | runner as #2419's: write-target check, BEGIN, `set local lock_timeout = '10s'` as the first statement, SQL, readiness, COMMIT, ROLLBACK on any failure; logs `server_version_num` first, as the waiver runner does | ~160 |
| `apps/web/package.json` | `pilot:apply-composite-set-null-scope`, `test:migrations:composite-set-null-scope` | +2 |
| `.github/workflows/apply-migrations.yml` | option list, `all` list (appended last), `list-check` list | 3 changed |
| `apps/web/scripts/pilot-apply-composite-set-null-scope-migration.test.ts` | runner transaction test, #2419's form | test |
| `apps/web/src/server/pilot/compositeSetNullScopeMigration.pg.test.ts` | real-database suite (section 5) | test |
| `apps/web/src/server/pilot/compositeSetNullScope.test.ts` | static guard (Q2) | test |

About 365 changed lines outside tests if Q1 is A. No app code, route, page,
permission, role or gate changes. `scripts/ci-classify-paths.mjs` is not needed:
`infra/azure/`, `apps/web/scripts/pilot-`, `.pg.test.ts`, `apps/web/package.json`
and `apply-migrations.yml` already route to the pg suites
(`scripts/ci-classify-paths.mjs:143-175`), and suites are discovered from the
`test:migrations:*` scripts (`apps/web/scripts/run-migration-suites.mjs:51-53`).

Readiness (each key must read true, a missing part counts as missing):
- the constraint exists under its name on its table, `contype = 'f'`,
  `convalidated`, target table and both column lists match by column name, and
  `confdeltype = 'n'` with `confdelsetcols` = exactly the pointer column. Read
  from the catalog, not from `pg_get_constraintdef` text, so `search_path`
  cannot change it;
- `organization_id` (and `annotation_set_id` for rows 6-7) still NOT NULL, and
  each pointer column still nullable: the waiver runner's guard against the
  wrong "fix" of making the gym column nullable.

Re-runs. `all` re-runs every migration each release. A re-run of this one finds
every key already scoped: nothing is dropped, nothing added, no comment written,
so no table lock is taken. A re-run of the four creating migrations does not
undo it: they add each key only when the name is absent (OBSERVED,
`capture_sessions_migration.sql:175-186`, `behavior_standards_migration.sql:62-71`;
rows 3, 4, 6, 7 are inside `create table if not exists`). Their runners' readiness
still passes on the new shape (OBSERVED: `pilot-apply-capture-sessions-migration.mjs:127-142`
asks `confdeltype = 'n'` and two key columns; the behavior-standards (`:64-68`)
and calibration-annotations (`:116-125`) runners ask the name only; the
intervention-executions runner asks nothing of these keys).

Locks. The first apply drops and re-adds seven keys: ACCESS EXCLUSIVE on each
referencing table and a lock on each target table while the key is re-checked
against the rows. The tables are small in a one-gym pilot (INFERRED). The 10 s
lock timeout ends a blocked apply with nothing half-done; the operator re-runs.

The original migration files are not edited, as #871 did not edit
`guardian_media_consent_migration.sql`: their name guards would not re-add the
key on a database that has it, so the new migration is what fixes existing
databases either way.

## 5. Tests that fail first

`compositeSetNullScopeMigration.pg.test.ts`, embedded PostgreSQL, a BEFORE
database (base schema plus every migration that creates these keys and their
tables, in `all` order) and an AFTER database (BEFORE plus this migration).

1. On BEFORE, each delete below is refused with 23502 naming `organization_id`
   (fails first: on AFTER it succeeds):
   - a take linked by a video; a recording session with a take and a video;
   - a decision linked by an execution; a session-script run linked by an
     execution; a standard named by a recognition;
   - in an in-progress set, a punch another event counters, and one a defence
     defends.
2. On AFTER, the same deletes succeed; the referencing row survives with only
   its pointer NULL and every other column unchanged (`organization_id`,
   `athlete_id`, `annotation_set_id`, the video's file columns).
3. Athlete purge with an execution linked to that athlete's decision: recorded
   on BEFORE as observed (row 3's open question); on AFTER it succeeds.
4. The four deletions in `calibrationEventsFreezeOldParent.pg.test.ts` (footage,
   clip, set, organization) still remove a submitted set's events on AFTER; a
   single event in a submitted set is still refused by the freeze.
5. The composite guarantee holds on AFTER: a video naming another gym's take,
   an execution naming another gym's decision, a counter naming another
   annotator's event, are each refused (23503).
6. Re-running the migration changes nothing: same constraint oids and
   definitions, same rows, and no lock on any of the seven tables (pg_locks read
   inside the re-run's transaction, as `earnedChoicesMigration.pg.test.ts` does).
7. Re-running the four creating migrations and their runners after this one
   passes and leaves every key scoped.
8. The runner refuses (and rolls back): a key still whole-key; `organization_id`
   made nullable; a pointer column made NOT NULL.

Runner test (stubbed client, #2419's form): `set local lock_timeout = '10s'`
directly after BEGIN and before the SQL; COMMIT only after readiness; a failed
readiness names the missing part and rolls back; a lock timeout (55P03) rolls
back and surfaces.

Static guard (Q2): every `foreign key (<2+ columns>) ... on delete set
null|default` in `infra/azure/*.sql` must carry a column list, or be named in a
list of keys a later migration re-scopes (the seven here plus
`pilot_waivers_parent_fk`, each with its fixing file). Fails first on main
(seven unlisted keys); a mutation adding a new whole-key composite must fail it.

Local run: the new pg suite and the runner test on this PC; known hang
`magicLinkRedemption.pg.test.ts` is not run here (CI).

## 6. Collisions

Open PRs checked 2026-12-04 (`gh pr view <n> --json files`, all 26
non-dependabot open PRs). None touches any file in section 4 except the shared
registration files `apps/web/package.json` (#2412, #2414, #2416, #2422, #2426,
#2427, #2430, #2432) and `.github/workflows/apply-migrations.yml` (#2412, #2422,
#2426, #2427, #2432): the exception in `CLOUD_LANE_RULES.md`; origin/main is
merged in before READY-FOR-MERGE-CHECK, both sides kept. No open PR touches
the four creating migrations or their runners. Re-checked before the build push.

## 7. Questions

**QUESTION FOR App Overwatch: Q1. Which of the seven whole-key keys does this lane fix?**

- **A (recommended):** all seven (section 3, rows 1-7), in the one migration.
  Same defect, same one-line fix each; rows 6-7 are live in the annotation tool
  and row 3 may block an athlete purge; one release step instead of three.
  Cost: rows 6-7 run through the calibration triggers, so more tests (section 5,
  items 1, 4, 5).
- **B:** rows 1-5 now (tables with no triggers); rows 6-7 stay in the
  `ACTIVE_WORK.md:237` follow-up row for a calibration lane.
- **C:** rows 1-2 only (the capture keys the brief names); rows 3-7 go to
  `ACTIVE_WORK.md` as follow-ups.

*Plain English: the same bug sits in seven places. A fixes all seven at once.
B leaves the two in the punch-labelling tool for later because they pass
through that tool's safety triggers. C fixes only the video ones.*

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "set
null", "column-list", "counter_fk", "defends_fk", "delete" with take/session;
found only OD-2026-12-02 item 8 F6, which logs the calibration item as a
follow-up and rules a UI sentence, not the key), `docs/current/ACTIVE_WORK.md:237`,
`CLOUD_LANE_RULES.md`, this lane's brief, #2390 comment 7420099846.

**QUESTION FOR App Overwatch: Q2. Add the static guard test (section 5)?**

- **A (recommended):** yes. Eight keys on main have carried this defect (the
  seven here and #871's), and a ninth was caught only by a pg test before merge
  (`coach_development_migration.sql:126-135`). A source scan catches the next
  one in the PR that adds it. Test-only, about 80 lines.
- **B:** no; the pg suite covers only the keys fixed here.

*Plain English: A adds an automatic check so the next migration with this
mistake fails CI before it merges.*

Checked, not answered in: the same sources as Q1.

## 8. Done when

This plan has `OVERWATCH: GO`, the one build PR is merged with CI green, and
"scope complete" is posted. The build PR carries `MIGRATIONS:
composite-set-null-scope`, two adversarial reviews (migration, minors' data),
the declaration block, and STATUS READY-FOR-MERGE-CHECK. The lane never applies
the migration; App Overwatch does at release.
