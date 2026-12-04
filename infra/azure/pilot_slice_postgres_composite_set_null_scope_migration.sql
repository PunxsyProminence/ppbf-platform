-- Seven composite foreign keys: scope each ON DELETE SET NULL to the pointer
-- column (lane CAPDEL; plan docs/current/CAPDEL_PLAN.md, GO'd by App Overwatch
-- on PR #2438, comment 7420963897, Q1 A: all seven keys in one migration).
--
-- THE DEFECT. Each key below is COMPOSITE -- (organization_id, <pointer>), or
-- (organization_id, annotation_set_id, <pointer>) -- and was declared ON DELETE
-- SET NULL with no column list. PostgreSQL then nulls EVERY column of the key,
-- organization_id included, and that column is NOT NULL. So deleting the row a
-- key points at fails:
--
--   23502: null value in column "organization_id" ... violates not-null constraint
--
-- It applies cleanly and fails only at delete time. The same defect was fixed
-- for pilot.waivers by pilot_slice_postgres_waiver_parent_fk_migration.sql
-- (#871), and caught before merge in the coach-development migration.
--
--   1-2. pilot.video_sessions -> recording_sessions, capture_takes. A take or a
--        filming session that a video links cannot be deleted, although the
--        capture-sessions header says such a delete "must never be blocked".
--        A take can name a boxer, so this is on the minors path.
--   3-4. pilot.intervention_executions -> shadow_decisions, session_script_runs.
--        A decision goes when its athlete or its deciding account is deleted, a
--        run when its session script is.
--   5.   pilot.recognitions -> behavior_standards.
--   6-7. pilot.calibration_annotation_events counter_against / defends_against
--        -> the event they point at, inside one annotator's set. Deleting an
--        event another event counters or defends failed, although the events
--        route says the link "is cleared".
--
-- THE FIX IS WHAT EACH KEY ALREADY MEANT: ON DELETE SET NULL (<pointer>). The
-- pointer goes and the row keeps its gym, its athlete and its set. The key
-- keeps every column, so a row still cannot name another gym's (or another
-- annotator's) row; only the delete action changes.
--
-- NOT THE OTHER "FIX". Making organization_id nullable would turn a failed
-- delete into a tenancy hole. The runner refuses a database where it is.
--
-- POSTGRESQL 15 IS REQUIRED for the column-list form; this refuses by name on
-- anything older and changes nothing. The runner logs server_version_num first.
-- The check is a DO block of its own, ahead of the one that alters the keys:
-- PL/pgSQL parses every statement of a block before it runs the first, so in
-- the same block an older server would stop at `set null (` with a syntax
-- error and never reach the named refusal.
--
-- RE-RUNNABLE AND SHAPE-AWARE. PostgreSQL cannot change a key's delete action
-- in place, so each key is dropped and re-added under its own name, in this
-- one transaction. The drop happens only while the key still has the broken
-- shape (confdeltype 'n' with no confdelsetcols); the add only while the name
-- is absent. A re-run therefore drops, adds and comments nothing, and takes no
-- table lock. A key found in any other shape is left alone, and the runner's
-- readiness then refuses the database by that key's name.
--
-- The four creating migrations are not edited: each adds its key only when the
-- name is absent, so a re-run of any of them leaves the scoped key as it is.
--
-- No begin;/commit; here on purpose: the runner
-- (apps/web/scripts/pilot-apply-composite-set-null-scope-migration.mjs) opens
-- the transaction and sets lock_timeout first.

do $pilot_composite_set_null_scope_pg15$
begin
  if current_setting('server_version_num')::int < 150000 then
    raise exception 'COMPOSITE_SET_NULL_SCOPE_REQUIRES_PG15: server_version_num is %, and ON DELETE SET NULL (column) needs 150000 or later. Nothing was changed.',
      current_setting('server_version_num');
  end if;
end
$pilot_composite_set_null_scope_pg15$;

do $pilot_composite_set_null_scope$
declare
  missing text;
begin
  -- Every table these keys join must already exist: this follows the
  -- capture-sessions, intervention-executions, behavior-standards and
  -- calibration-annotations migrations.
  select string_agg(t, ', ') into missing
    from unnest(array[
      'pilot.video_sessions', 'pilot.recording_sessions', 'pilot.capture_takes',
      'pilot.intervention_executions', 'pilot.shadow_decisions', 'pilot.session_script_runs',
      'pilot.recognitions', 'pilot.behavior_standards',
      'pilot.calibration_annotation_events'
    ]) as wanted(t)
   where to_regclass(t) is null;
  if missing is not null then
    raise exception 'COMPOSITE_SET_NULL_SCOPE_MISSING_TABLE: %. Nothing was changed.', missing;
  end if;

  -- 1. video -> recording session.
  if exists (select 1 from pg_constraint where conname = 'video_sessions_recording_session_fk' and conrelid = to_regclass('pilot.video_sessions')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.video_sessions drop constraint video_sessions_recording_session_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'video_sessions_recording_session_fk' and conrelid = to_regclass('pilot.video_sessions')) then
    alter table pilot.video_sessions add constraint video_sessions_recording_session_fk
      foreign key (organization_id, recording_session_id)
      references pilot.recording_sessions(organization_id, recording_session_id)
      on delete set null (recording_session_id);
    comment on constraint video_sessions_recording_session_fk on pilot.video_sessions is
      'ON DELETE SET NULL (recording_session_id) only: the video keeps its gym and loses the grouping. The whole-key form nulled organization_id (NOT NULL), so the session delete failed (lane CAPDEL).';
  end if;

  -- 2. video -> capture take.
  if exists (select 1 from pg_constraint where conname = 'video_sessions_capture_take_fk' and conrelid = to_regclass('pilot.video_sessions')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.video_sessions drop constraint video_sessions_capture_take_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'video_sessions_capture_take_fk' and conrelid = to_regclass('pilot.video_sessions')) then
    alter table pilot.video_sessions add constraint video_sessions_capture_take_fk
      foreign key (organization_id, capture_take_id)
      references pilot.capture_takes(organization_id, capture_take_id)
      on delete set null (capture_take_id);
    comment on constraint video_sessions_capture_take_fk on pilot.video_sessions is
      'ON DELETE SET NULL (capture_take_id) only: the video keeps its gym and loses the take. The whole-key form nulled organization_id (NOT NULL), so the take delete failed (lane CAPDEL).';
  end if;

  -- 3. intervention execution -> decision.
  if exists (select 1 from pg_constraint where conname = 'pilot_intervention_executions_decision_fk' and conrelid = to_regclass('pilot.intervention_executions')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.intervention_executions drop constraint pilot_intervention_executions_decision_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pilot_intervention_executions_decision_fk' and conrelid = to_regclass('pilot.intervention_executions')) then
    alter table pilot.intervention_executions add constraint pilot_intervention_executions_decision_fk
      foreign key (organization_id, decision_id)
      references pilot.shadow_decisions(organization_id, decision_id)
      on delete set null (decision_id);
    comment on constraint pilot_intervention_executions_decision_fk on pilot.intervention_executions is
      'ON DELETE SET NULL (decision_id) only: the execution keeps its gym and athlete. The whole-key form nulled organization_id (NOT NULL), so deleting the decision failed (lane CAPDEL).';
  end if;

  -- 4. intervention execution -> session-script run.
  if exists (select 1 from pg_constraint where conname = 'pilot_intervention_executions_session_run_fk' and conrelid = to_regclass('pilot.intervention_executions')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.intervention_executions drop constraint pilot_intervention_executions_session_run_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pilot_intervention_executions_session_run_fk' and conrelid = to_regclass('pilot.intervention_executions')) then
    alter table pilot.intervention_executions add constraint pilot_intervention_executions_session_run_fk
      foreign key (organization_id, session_run_id)
      references pilot.session_script_runs(organization_id, run_id)
      on delete set null (session_run_id);
    comment on constraint pilot_intervention_executions_session_run_fk on pilot.intervention_executions is
      'ON DELETE SET NULL (session_run_id) only: the execution keeps its gym and athlete. The whole-key form nulled organization_id (NOT NULL), so deleting the run failed (lane CAPDEL).';
  end if;

  -- 5. recognition -> posted standard.
  if exists (select 1 from pg_constraint where conname = 'pilot_recognitions_standard_fk' and conrelid = to_regclass('pilot.recognitions')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.recognitions drop constraint pilot_recognitions_standard_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pilot_recognitions_standard_fk' and conrelid = to_regclass('pilot.recognitions')) then
    alter table pilot.recognitions add constraint pilot_recognitions_standard_fk
      foreign key (organization_id, standard_id)
      references pilot.behavior_standards(organization_id, standard_id)
      on delete set null (standard_id);
    comment on constraint pilot_recognitions_standard_fk on pilot.recognitions is
      'ON DELETE SET NULL (standard_id) only: the recognition keeps its gym and athlete. The whole-key form nulled organization_id (NOT NULL), so deleting the standard failed (lane CAPDEL).';
  end if;

  -- 6-7. Calibration relationships. The key keeps annotation_set_id, so a
  -- relationship still cannot cross annotators; SET NULL now clears only the
  -- pointer. The update it makes runs through the events' triggers like any
  -- other update; this migration changes none of them.
  if exists (select 1 from pg_constraint where conname = 'pilot_calibration_events_counter_fk' and conrelid = to_regclass('pilot.calibration_annotation_events')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.calibration_annotation_events drop constraint pilot_calibration_events_counter_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pilot_calibration_events_counter_fk' and conrelid = to_regclass('pilot.calibration_annotation_events')) then
    alter table pilot.calibration_annotation_events add constraint pilot_calibration_events_counter_fk
      foreign key (organization_id, annotation_set_id, counter_against_event_id)
      references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id)
      on delete set null (counter_against_event_id);
    comment on constraint pilot_calibration_events_counter_fk on pilot.calibration_annotation_events is
      'ON DELETE SET NULL (counter_against_event_id) only: the countering event stays in its gym and set. The whole-key form nulled organization_id and annotation_set_id (NOT NULL), so the delete failed (lane CAPDEL).';
  end if;

  if exists (select 1 from pg_constraint where conname = 'pilot_calibration_events_defends_fk' and conrelid = to_regclass('pilot.calibration_annotation_events')
               and contype = 'f' and confdeltype = 'n' and confdelsetcols is null) then
    alter table pilot.calibration_annotation_events drop constraint pilot_calibration_events_defends_fk;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pilot_calibration_events_defends_fk' and conrelid = to_regclass('pilot.calibration_annotation_events')) then
    alter table pilot.calibration_annotation_events add constraint pilot_calibration_events_defends_fk
      foreign key (organization_id, annotation_set_id, defends_against_event_id)
      references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id)
      on delete set null (defends_against_event_id);
    comment on constraint pilot_calibration_events_defends_fk on pilot.calibration_annotation_events is
      'ON DELETE SET NULL (defends_against_event_id) only: the defending event stays in its gym and set. The whole-key form nulled organization_id and annotation_set_id (NOT NULL), so the delete failed (lane CAPDEL).';
  end if;
end
$pilot_composite_set_null_scope$;
