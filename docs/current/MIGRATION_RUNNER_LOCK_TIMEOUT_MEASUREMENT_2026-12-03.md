# Migration runner lock_timeout measurement (2026-12-03)

Lane LOCKTO-LIST. Read-only measurement, no code change. Ruling: measure first (ACTIVE_WORK, "Follow-ups from the 2026-12-02 lanes", "Migration runners").

All counts are OBSERVED unless labelled: read from `apps/web/scripts/pilot-apply-*-migration.mjs` and `infra/azure/*.sql` on main `5883a609` (git grep / file reads, no database touched). The per-runner lock column is INFERRED: it comes from a regex over the SQL text (`ALTER TABLE`, `CREATE INDEX`, `UPDATE`, `CREATE TABLE ... REFERENCES`), not from running the SQL. Lock names are PostgreSQL's documented lock modes (https://www.postgresql.org/docs/current/explicit-locking.html and the `ALTER TABLE` / `CREATE INDEX` / `CREATE TRIGGER` reference pages); they are taken from that documentation, not re-tested here.

## Summary

- 222 `pilot-apply-*-migration.mjs` files on main; 188 contain no `lock_timeout` text; 34 do (OBSERVED, git grep; matches App Overwatch's 222 / 188).
- None of the 188 SQL files they run sets `lock_timeout` either (OBSERVED, grep over their SQL).
- **No shared helper.** Each runner carries its own copy of `applyMigrationTransaction`. The only `lib/` import any of them has is `./lib/postgres-write-target.mjs` (33 of the 188), which is a target guard, not a transaction helper. One edit cannot cover them all.
- **The 'all' option re-runs every runner.** `.github/workflows/apply-migrations.yml` case `all` (line 466 on main) loops every increment; its own comment says re-running applied migrations is a no-op "so the set can be applied wholesale". So the DDL below can run against live tables on any dispatch of `all`, not only on the first apply. (OBSERVED, workflow lines 466-474.)
- 11 of the 188 runners do not issue `BEGIN`: the SQL opens and closes its own transaction, and the runner comments say to keep it that way (e.g. `pilot-apply-board-role-migration.mjs:7-9`). A `set local` after a runner-side BEGIN does not apply to them; they need a session-level `set lock_timeout` before `client.query(sql)`.

| Strongest lock the runner's SQL takes | Runners |
|---|---|
| 1. ALTER TABLE on an existing table | 92 |
| 2. CREATE INDEX (non-concurrent) on an existing table, nothing stronger | 8 |
| 3. data write on an existing table, nothing stronger | 5 |
| 4. new tables with FK to existing tables, or function/view/trigger DDL, nothing stronger | 82 |
| 5. new tables only, no reference to an existing table | 1 |
| Total | 188 |

Tiers 1 and 2 are the ones where a lock wait can block other work (ACCESS EXCLUSIVE / SHARE queue behind any open transaction on the table, and every later query on the table then queues behind the migration). Tier 3 only waits behind a conflicting DDL lock. Tier 4's FK case waits behind writers to the referenced table. Tier 5 takes no lock anything else holds.

## Recommendation

Add a one-line `lock_timeout` to the runners, in one of three cuts. Costs are file and line counts for the code PR that would follow (not this one):

| Option | Files | Lines added | Covers |
|---|---|---|---|
| A. Tiers 1-2 only (alter or index an existing table) | 100 | about 100 | every runner that takes ACCESS EXCLUSIVE or SHARE on an existing table |
| B. A plus tiers 3-4 | 187 | about 187 | adds data writes, FK-to-existing-table creates, trigger/view DDL |
| C. All 188 | 188 | about 188 | adds the 1 new-table-only runner (nothing to wait on) |

Each added line is the same one #2345 and #2361 used, right after `BEGIN` (`await client.query("set local lock_timeout = '10s'");`, `pilot-apply-pathway-catalog-migration.mjs:133`). For the 11 self-transacting runners the line is session-level (`set lock_timeout = '10s'`) before `client.query(sql)`; they are listed in the table below ("self-txn"). The runner for shadow-runtime applies seven SQL files in one runner (listed in its row), so it needs one line, not seven.

**Recommended: C, all 188 runners, one mechanical code PR (188 files, about 188 added lines, under the 400-line size rule).** Reason (INFERRED from the documented lock modes): tiers 1-2 take ACCESS EXCLUSIVE or SHARE and are the worst case, but tier 4 is not harmless (a new table with a foreign key takes SHARE ROW EXCLUSIVE on the referenced table, which conflicts with ordinary writers, and 82 runners are in that tier), and tier 3 can wait behind DDL. Because `all` re-runs every runner, the difference between A (100 files) and C (188 files) is 88 identical one-line edits, and C leaves a rule a test can enforce ("every runner sets lock_timeout"), where A leaves 88 exceptions to explain. If App Overwatch wants a smaller first step, A is the cut by risk (100 files). A shared helper would not be cheaper: every runner would still need its import and call changed, so it touches the same 188 files plus a new file, and it would rewrite applied production runners (the `pilot-apply-shadow-runtime-migration.mjs` header explicitly warns against refactoring an applied runner as a side effect). A database-level setting on the migration role would cover all runners with no file changes, but it is a database change and is UNVERIFIED (not checked whether the runners use a dedicated role); that is a question for Jason, not this lane.

Open question left for App Overwatch, not guessed: the lock_timeout value. #2345 and #2361 use 10s; this document assumes the same.

## Runners without lock_timeout (188)

Columns: runner (all under `apps/web/scripts/`), SQL file (under `infra/azure/`, prefix `pilot_slice_postgres_` dropped), strongest lock found (INFERRED, see above), notes. "self-txn" = runner issues no BEGIN.

### Tier 1: ALTER TABLE on an existing table (92)

| Runner | SQL | Strongest lock | Notes |
|---|---|---|---|
| `achievements` | `achievements_migration.sql` | ALTER TABLE on existing pilot.goals (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `announcement-placements` | `announcement_placements_migration.sql` | ALTER TABLE on existing pilot.announcements (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `assessment-catalog` | `assessment_catalog_migration.sql` | ALTER TABLE on existing pilot.assessment_protocols (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `assessment-protocols` | `assessment_protocols_migration.sql` | ALTER TABLE on existing pilot.assessments (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `athlete-check-in-measures` | `athlete_check_in_measures_migration.sql` | ALTER TABLE on existing pilot.athlete_check_ins (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `athlete-development-block-competition-target` | `athlete_development_block_competition_target_migration.sql` | ALTER TABLE on existing pilot.athlete_development_blocks (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `athlete-development-block-objectives` | `athlete_development_block_objectives_migration.sql` | ALTER TABLE/DROP on existing  (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `athlete-mental-skills-remove` | `athlete_mental_skills_remove_migration.sql` | ALTER TABLE/DROP on existing pilot.athlete_mental_skill_entries (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `athlete-metrics` | `athlete_metrics_migration.sql` | ALTER TABLE on existing pilot.sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `attendance-parent-method` | `attendance_parent_method_migration.sql` | ALTER TABLE/DROP on existing pilot.scheduler_attendance (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `attendance-walk-in-method` | `attendance_walk_in_method_migration.sql` | ALTER TABLE/DROP on existing pilot.scheduler_attendance (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `audit-event-vocabulary` | `audit_event_vocabulary_migration.sql` | ALTER TABLE/DROP on existing pilot.audit_events (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `behavior-standards` | `behavior_standards_migration.sql` | ALTER TABLE on existing pilot.recognitions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `board-role` | `board_role_migration.sql` | ALTER TABLE/DROP on existing pilot.accounts, pilot.organization_memberships (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `calibration-adjudication` | `calibration_adjudication_migration.sql` | ALTER TABLE on existing pilot.calibration_annotation_events (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `calibration-adjudication-revisions` | `calibration_adjudication_revisions_migration.sql` | ALTER TABLE on existing pilot.calibration_adjudications (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `calibration-annotations` | `calibration_annotations_migration.sql` | ALTER TABLE on existing pilot.calibration_clips (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `calibration-gold` | `calibration_gold_migration.sql` | ALTER TABLE on existing pilot.calibration_clips, pilot.calibration_adjudications (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `calibration-projects` | `calibration_projects_migration.sql` | ALTER TABLE on existing pilot.video_sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `calibration-remark-pass` | `calibration_remark_pass_migration.sql` | ALTER TABLE/DROP on existing pilot.calibration_annotation_sets (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `capability-feeder-tracks` | `capability_feeder_tracks_migration.sql` | ALTER TABLE on existing pilot.shadow_library_capability_map (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `capture-participants` | `capture_participants_migration.sql` | ALTER TABLE on existing pilot.video_sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `capture-sessions` | `capture_sessions_migration.sql` | ALTER TABLE on existing pilot.video_sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `coach-cards` | `coach_cards_migration.sql` | ALTER TABLE on existing pilot.drill_assignments (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `cohort-definitions-discipline-fk` | `cohort_definitions_discipline_fk_migration.sql` | ALTER TABLE on existing pilot.cohort_definitions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `competition-results` | `competition_results_migration.sql` | ALTER TABLE on existing pilot.external_competition_entries (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `content-import` | `content_import_migration.sql` | ALTER TABLE/DROP on existing  (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `data-retention-deletion` | `data_retention_deletion_migration.sql` | ALTER TABLE on existing pilot.accounts, pilot.athletes (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `dead-schema-removal` | `dead_schema_removal_migration.sql` | ALTER TABLE/DROP on existing  (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `discipline-fk-validation` | `discipline_fk_validation_migration.sql` | ALTER TABLE on existing pilot.drill_library, pilot.session_scripts, pilot.cohort_definitions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-exit-correction-fields` | `drill_exit_correction_fields_migration.sql` | ALTER TABLE on existing pilot.drill_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-library-check-drop` | `drill_library_check_drop_migration.sql` | ALTER TABLE/DROP on existing pilot.drill_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-library-discipline-fk` | `drill_library_discipline_fk_migration.sql` | ALTER TABLE on existing pilot.drill_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-long-road-label` | `drill_long_road_label_migration.sql` | ALTER TABLE/DROP on existing pilot.drill_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-owner-authored-label` | `drill_owner_authored_label_migration.sql` | ALTER TABLE/DROP on existing pilot.drill_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-reference-provenance` | `drill_reference_provenance_migration.sql` | ALTER TABLE/DROP on existing pilot.drills (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-versioning` | `drill_versioning_migration.sql` | ALTER TABLE/DROP on existing pilot.drills (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drill-vocabulary-widening` | `drill_vocabulary_widening_migration.sql` | ALTER TABLE/DROP on existing pilot.drill_scale_levels, pilot.drill_stop_rules (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `drills` | `drills_migration.sql` | ALTER TABLE on existing pilot.drill_assignments (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `emergency-contact-note` | `emergency_contact_note_migration.sql` | ALTER TABLE on existing pilot.athletes (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `film-study-coach-reported` | `film_study_coach_reported_migration.sql` | ALTER TABLE/DROP on existing pilot.shadow_film_study_proposals (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `film-study-revisions` | `film_study_revisions_migration.sql` | ALTER TABLE/DROP on existing pilot.shadow_film_study_proposals (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `first-login-pin` | `first_login_pin_migration.sql` | ALTER TABLE on existing pilot.accounts (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `gear-vendors` | `gear_vendors_migration.sql` | ALTER TABLE on existing pilot.gear_products (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `goal-category-progress` | `goal_category_progress_migration.sql` | ALTER TABLE/DROP on existing pilot.goals (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `guardian-media-consent` | `guardian_media_consent_migration.sql` | ALTER TABLE on existing pilot.waivers (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `magic-link` | `magic_link_migration.sql` | ALTER TABLE/DROP on existing pilot.accounts (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `medical-clearance-expiry` | `medical_clearance_expiry_migration.sql` | ALTER TABLE on existing pilot.shadow_medical_administrative_status (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `membership-account-fk` | `membership_account_fk_migration.sql` | ALTER TABLE on existing pilot.organization_memberships (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `microsoft-identity-binding` | `microsoft_identity_binding_migration.sql` | ALTER TABLE on existing pilot.accounts (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `milestone-undo` | `milestone_undo_migration.sql` | ALTER TABLE on existing pilot.athlete_milestones (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `multidiscipline` | `multidiscipline_migration.sql` | ALTER TABLE on existing pilot.drill_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `multiorg` | `multiorg_migration.sql` | ALTER TABLE/DROP on existing pilot.accounts, pilot.session_tokens, pilot.athletes, pilot.goals, pilot.sessions, pilot.coach_reviews, pilot.shadow_intake, pilot.audit_events (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `observation-author-role` | `observation_author_role_migration.sql` | ALTER TABLE on existing pilot.coach_observations (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `one-percent-nomination-athlete-cascade` | `one_percent_nomination_athlete_cascade_migration.sql` | ALTER TABLE/DROP on existing pilot.one_percent_nominations (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `parent-authored-purge` | `parent_authored_purge_migration.sql` | ALTER TABLE/DROP on existing pilot.coach_observations, pilot.parent_task_state (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `parent-hub-placement` | `parent_hub_placement_migration.sql` | ALTER TABLE/DROP on existing pilot.announcements (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `parent-password` | `parent_password_migration.sql` | ALTER TABLE on existing pilot.accounts, pilot.session_tokens (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `platform-library-scope` | `platform_library_scope_migration.sql` | ALTER TABLE/DROP on existing pilot.accounts, pilot.organization_memberships, pilot.athletes, pilot.shadow_evidence_items, pilot.shadow_library_documents, pilot.shadow_library_chunks (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `progression-gap-recovery` | `progression_gap_recovery_migration.sql` | ALTER TABLE/DROP on existing pilot.progression_gaps (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `publication-retraction` | `publication_retraction_migration.sql` | ALTER TABLE/DROP on existing pilot.video_publications, pilot.research_library (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `rabbit-holes` | `rabbit_holes_migration.sql` | ALTER TABLE/DROP on existing  (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `readiness-provenance` | `readiness_provenance_migration.sql` | ALTER TABLE on existing pilot.readiness (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `research-requirement-subject` | `research_requirement_subject_migration.sql` | ALTER TABLE on existing pilot.shadow_research_requirements (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `retraction-surveillance` | `retraction_surveillance_migration.sql` | ALTER TABLE on existing pilot.shadow_library_sources (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `safety-escalations` | `safety_escalations_migration.sql` | ALTER TABLE/DROP on existing  (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `scheduler-coaching-request-withdrawn` | `scheduler_coaching_request_withdrawn_migration.sql` | ALTER TABLE/DROP on existing pilot.scheduler_coaching_requests (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-close` | `session_close_migration.sql` | ALTER TABLE on existing pilot.sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-duration` | `session_duration_migration.sql` | ALTER TABLE on existing pilot.sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-expiry` | `session_expiry_migration.sql` | ALTER TABLE on existing pilot.session_tokens (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-rpe-semantics` | `session_rpe_semantics_migration.sql` | ALTER TABLE on existing pilot.sessions (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-run-plain` | `session_run_plain_migration.sql` | ALTER TABLE/DROP on existing pilot.session_script_runs (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-run-show-on-wall` | `session_run_show_on_wall_migration.sql` | ALTER TABLE/DROP on existing pilot.session_script_runs (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-run-state` | `session_run_state_migration.sql` | ALTER TABLE/DROP on existing pilot.session_script_runs (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `session-scripts-discipline-fk` | `session_scripts_discipline_fk_migration.sql` | ALTER TABLE on existing pilot.session_scripts (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `shadow-chunk-embedding` | `shadow_chunk_embedding_migration.sql` | ALTER TABLE on existing pilot.shadow_library_chunks (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `shadow-evidence` | `shadow_evidence_migration.sql` | ALTER TABLE on existing pilot.shadow_library_sources, pilot.shadow_library_documents (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `shadow-filter-reason` | `shadow_filter_reason_migration.sql` | ALTER TABLE on existing pilot.shadow_chat_messages (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `shadow-formula-foundation` | `shadow_formula_foundation_migration.sql` | ALTER TABLE on existing pilot.shadow_formula_observations, pilot.shadow_formula_results, pilot.shadow_formula_baseline_snapshots (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `shadow-job-lease` | `shadow_job_lease_migration.sql` | ALTER TABLE on existing pilot.shadow_jobs (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn |
| `shadow-runtime` | `shadow_runtime_migration.sql`<br>`shadow_formula_foundation_migration.sql`<br>`shadow_evidence_migration.sql`<br>`shadow_job_lease_migration.sql`<br>`board_role_migration.sql`<br>`shadow_decision_loop_migration.sql`<br>`shadow_chunk_embedding_migration.sql` | ALTER TABLE/DROP on existing pilot.shadow_feedback, pilot.shadow_authority_checks, pilot.shadow_library_sources, pilot.shadow_library_documents, pilot.accounts, pilot.organization_memberships, pilot.shadow_library_chunks (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) | self-txn, applies 7 SQL files |
| `source-rights` | `source_rights_migration.sql` | ALTER TABLE on existing pilot.shadow_library_sources, pilot.shadow_library_chunks (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `sparring-attempt-contexts` | `sparring_attempt_contexts_migration.sql` | ALTER TABLE/DROP on existing pilot.training_attempts (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `sparring-exposure-contact-stage` | `sparring_exposure_contact_stage_migration.sql` | ALTER TABLE on existing pilot.sparring_exposure (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `sparring-exposure-session-date` | `sparring_exposure_session_date_migration.sql` | ALTER TABLE on existing pilot.sparring_exposure (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `video-clip-tags-sparring-link` | `video_clip_tags_sparring_link_migration.sql` | ALTER TABLE on existing pilot.video_clip_tags (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `video-sessions` | `video_sessions_migration.sql` | ALTER TABLE/DROP on existing  (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `volunteer-program` | `volunteer_program_migration.sql` | ALTER TABLE on existing pilot.volunteers (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `waiver-parent-fk` | `waiver_parent_fk_migration.sql` | ALTER TABLE/DROP on existing pilot.waivers (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `waiver-recorded-by` | `waiver_recorded_by_migration.sql` | ALTER TABLE on existing pilot.waivers (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `waiver-status-check` | `waiver_status_check_migration.sql` | ALTER TABLE on existing pilot.waivers (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |
| `workout-template-details` | `workout_template_details_migration.sql` | ALTER TABLE/DROP on existing pilot.workout_templates, pilot.workout_template_items (ACCESS EXCLUSIVE for most forms; ADD FOREIGN KEY is SHARE ROW EXCLUSIVE) |  |

### Tier 2: CREATE INDEX (non-concurrent) on an existing table, nothing stronger (8)

| Runner | SQL | Strongest lock | Notes |
|---|---|---|---|
| `audit-events-entity-index` | `audit_events_entity_index_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.audit_events (SHARE) |  |
| `family-message-reads` | `family_message_reads_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.coach_observations (SHARE) |  |
| `family-message-replies` | `family_message_replies_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.coach_observations (SHARE) |  |
| `intervention-executions` | `intervention_executions_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.shadow_decisions (SHARE) |  |
| `scheduler-race` | `scheduler_registration_race_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.scheduler_registrations (SHARE) |  |
| `session-objective-link` | `session_objective_link_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.athlete_development_block_objectives (SHARE) |  |
| `video-clip-tags` | `video_clip_tags_migration.sql` | CREATE INDEX (non-concurrent) on existing pilot.video_sessions (SHARE) |  |
| `rate-limit` | `rate_limit_migration.sql` | CREATE INDEX (non-concurrent) on pilot.auth_rate_limit_buckets (SHARE); the SQL header says the table already exists in every deployed environment | |

### Tier 3: data write on an existing table, nothing stronger (5)

| Runner | SQL | Strongest lock | Notes |
|---|---|---|---|
| `clearance-type-seeds` | `clearance_type_seeds_migration.sql` | INSERT seeds into existing pilot.clearance_types (ROW EXCLUSIVE) |  |
| `compliance-rule-seeds` | `compliance_rule_seeds_migration.sql` | INSERT seeds into existing pilot.compliance_rules (ROW EXCLUSIVE) |  |
| `contact-clearance-lesson` | `contact_clearance_lesson_migration.sql` | data write on existing pilot.safety_gates (ROW EXCLUSIVE) |  |
| `intake-case-primary-athlete` | `intake_case_primary_athlete_migration.sql` | data UPDATE on existing pilot.intake_cases (ROW EXCLUSIVE) |  |
| `org-quotes-d19` | `org_quotes_d19_migration.sql` | data write on existing pilot.org_quotes (ROW EXCLUSIVE) |  |

### Tier 4: new tables with FK to existing tables, or function/view/trigger DDL, nothing stronger (82)

| Runner | SQL | Strongest lock | Notes |
|---|---|---|---|
| `activity-log` | `activity_log_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `announcements` | `announcements_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-capacity-notes` | `athlete_capacity_notes_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-check-ins` | `athlete_check_ins_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-contact-caps` | `athlete_contact_caps_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-development-blocks` | `athlete_development_blocks_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-injuries` | `athlete_injuries_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-mental-skills` | `athlete_mental_skills_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-minor-limits` | `athlete_minor_limits_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-pathway` | `athlete_pathway_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `athlete-rest-marks` | `athlete_rest_marks_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `attendance-precedence` | `attendance_precedence_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `block-review` | `block_review_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `board-seats` | `board_seats_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `calibration-events-freeze-old-parent` | `calibration_events_freeze_old_parent_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `clearance-register` | `clearance_register_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `club-members` | `club_members_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `coach-coverage` | `coach_coverage_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `coach-development` | `coach_development_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `competence-cohorts` | `competence_cohorts_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `compliance` | `compliance_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `content-labels` | `content_labels_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `drill-floor-validations` | `drill_floor_validations_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `drill-library-v3` | `drill_library_v3_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `drill-secondary-skills` | `drill_secondary_skills_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `email-alert-sends` | `email_alert_sends_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `email-alert-switches` | `email_alert_switches_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `external-competition` | `external_competition_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `family-goals` | `family_goals_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `family-reply-reads` | `family_reply_reads_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `family-support-records` | `family_support_records_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `family-threads` | `family_threads_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `feedback` | `feedback_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `film-study-proposals` | `film_study_proposals_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `floor-groups` | `floor_groups_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `floor-hours-ledger` | `floor_hours_ledger_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `gear` | `gear_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `grant-obligations` | `grant_obligations_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `gym-tvs` | `gym_tvs_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `intervention-evidence` | `intervention_evidence_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `intervention-protocols` | `intervention_protocols_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `labeller-credentials` | `labeller_credentials_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `local-findings` | `local_findings_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `medical-restrictions` | `medical_restrictions_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `onboarding` | `onboarding_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) | self-txn |
| `one-percent-club` | `one_percent_club_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `org-quotes` | `org_quotes_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `organization-email-alert-events` | `organization_email_alert_events_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `organization-tablet-idle-policy` | `organization_tablet_idle_policy_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `organization-video-policy` | `organization_video_policy_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `parent-resources` | `parent_resources_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `parent-task-state` | `parent_task_state_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `payments` | `payments_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `profile-identity` | `profile_identity_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `program-memberships` | `program_memberships_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `program-phases` | `program_phases_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `programs` | `programs_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `progression` | `progression_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `public-interest` | `public_interest_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `publications` | `publications_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `release-restrictions` | `release_restrictions_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `research-triage-view` | `research_triage_view_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) | self-txn |
| `retained-media-restriction` | `retained_media_restriction_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `round-timers` | `round_timers_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `safety-flags` | `safety_flags_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `safety-gate-matrix` | `safety_gate_matrix_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `scheduler-tables` | `scheduler_tables_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `session-block-link` | `session_block_link_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `session-scripts` | `session_scripts_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `session-staff-notes` | `session_staff_notes_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `shadow-decision-loop` | `shadow_decision_loop_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) | self-txn |
| `shadow-research-submissions` | `shadow_research_submissions_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `source-citation-checks` | `source_citation_checks_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `sparring-exposure` | `sparring_exposure_and_load_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `training-attempt-reviews` | `training_attempt_reviews_migration.sql` | function/view/trigger DDL only (a trigger on an existing table is SHARE ROW EXCLUSIVE; not separated here) |  |
| `training-attempts` | `training_attempts_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `training-holds` | `training_holds_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `training-tracks` | `training_tracks_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `transfer-claims` | `transfer_claims_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `workout-issues` | `workout_issues_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `workout-templates-v2` | `workout_templates_v2_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |
| `wrestling-league` | `wrestling_league_migration.sql` | CREATE TABLE with a foreign key to an existing table (SHARE ROW EXCLUSIVE on the referenced table) |  |

### Tier 5: new tables only, no reference to an existing table (1)

| Runner | SQL | Strongest lock | Notes |
|---|---|---|---|
| `method-naming` | `method_naming_migration.sql` | CREATE TABLE pilot.methods + INSERT into it (new table only) |  |

## How this was measured

1. `git grep -L lock_timeout` over `apps/web/scripts/pilot-apply-*-migration.mjs` for the list; `git grep -l` for the 34 that have it.
2. For each runner, the SQL file name(s) read from the runner's `infra/azure/...sql` path string; comments stripped from the SQL.
3. Regex classification of the SQL: `ALTER TABLE` / `DROP` on a table the same file did not `CREATE`; `CREATE INDEX` without `CONCURRENTLY` on such a table; `UPDATE`/`DELETE` on such a table; `CREATE TABLE` with `REFERENCES` to a table the file did not create; function/view/trigger DDL. Five rows were corrected by reading the SQL (aliased `UPDATE`, seed `INSERT`s), and `rate-limit` was moved to tier 2 after review because its SQL header says the table already exists in deployed environments. Limits: a regex does not see statements built inside a function body or a `DO` block, and an `ALTER TABLE` on a table created by an earlier migration is counted as "existing" even on a fresh database, where it would not contend. No `CREATE INDEX CONCURRENTLY` was found in any of the 188.
4. No database was contacted.
