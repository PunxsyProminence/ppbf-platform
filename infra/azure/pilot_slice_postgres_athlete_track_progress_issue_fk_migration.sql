-- The plan mark's link to an issued workout gets a delete action (lane
-- ATHDEL-FK-1; App Overwatch on issue #3013, comments 8050929057 answer 3 and
-- 8051681366 answer 3).
--
-- THE DEFECT. pilot.athlete_track_session_progress keys its optional issue_id
-- onto pilot.workout_issues with no delete action. Deleting an athlete cascades
-- to their issued workouts and to their development blocks, and the marks leave
-- with the blocks. PostgreSQL fires those two cascades in the order of their
-- trigger names as text, and the names end in object ids
-- (RI_ConstraintTrigger_a_NNNN), so the order is an accident of how the
-- database was built. Blocks first: the marks are gone before the issue key is
-- checked. Issued workouts first: the check still finds the mark, and the whole
-- delete is refused (23503), the retention purge's included
-- (apps/web/scripts/pilot-cleanup-deleted-data.mjs).
--
-- THE FIX: ON DELETE SET NULL (issue_id), so neither order refuses. issue_id is
-- an optional reference, never read as proof that the session was done, so when
-- the issued workout it names is deleted the mark stays as the coach made it
-- and only the pointer goes. When the athlete is deleted their marks still go,
-- with the blocks. The column list matters: the whole-key form would null
-- organization_id too, which is NOT NULL, and the delete would fail (the defect
-- pilot_slice_postgres_composite_set_null_scope_migration.sql fixed).
--
-- POSTGRESQL 15 IS REQUIRED for the column list. The check is a block of its
-- own, ahead of the one that names the list: PL/pgSQL parses a whole block
-- before it runs any of it, so in one block an older server would stop at a
-- syntax error and never reach the named refusal.
--
-- ONLY THE DELETE ACTION CHANGES: same name, same columns, same target, no row
-- touched. PostgreSQL cannot change a key's action in place, so the key is
-- dropped and added again in one transaction. It is dropped only while it has
-- no action ('a') and added only while its name is absent. A key that already
-- has any other delete action is left alone, and the runner's readiness check
-- refuses it by name unless it is exactly this one.
-- The table's own migration is not edited and does not undo this on a re-run:
-- it creates the table only when it is absent.
--
-- LOCKS (PostgreSQL docs, ALTER TABLE). Dropping a key takes ACCESS EXCLUSIVE
-- on the marks, and PostgreSQL takes the same on the table the key points at;
-- adding one takes SHARE ROW EXCLUSIVE on both and scans the marks to check
-- every row. So the first apply takes ACCESS EXCLUSIVE on both up front, the
-- issued workouts first, both NOWAIT: it never waits for a table lock, queues
-- no traffic behind it and cannot deadlock. Reads and writes of the two tables
-- wait until it commits. A busy table ends the attempt (55P03) with nothing
-- changed and the runner tries again. A re-run reads the catalog, finds the key
-- done and locks neither table.
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-athlete-track-progress-issue-fk-migration.mjs)
-- opens the transaction and sets the timeouts.
--
-- DEPENDS ON pilot.athlete_track_session_progress (the
-- athlete-track-session-progress migration), which depends on
-- pilot.workout_issues.

do $athlete_track_progress_issue_fk_pg15$
begin
  if current_setting('server_version_num')::int < 150000 then
    raise exception 'ATHLETE_TRACK_PROGRESS_ISSUE_FK_REQUIRES_PG15: server_version_num is %, and ON DELETE SET NULL (column) needs 150000 or later. Nothing was changed.',
      current_setting('server_version_num');
  end if;
end
$athlete_track_progress_issue_fk_pg15$;

do $athlete_track_progress_issue_fk$
declare
  marks constant regclass := to_regclass('pilot.athlete_track_session_progress');
  issues constant regclass := to_regclass('pilot.workout_issues');
  key_name constant name := 'pilot_athlete_track_session_progress_issue_fk';
begin
  if marks is null then
    raise exception 'ATHLETE_TRACK_PROGRESS_ISSUE_FK_NOT_READY: pilot.athlete_track_session_progress does not exist -- apply the athlete-track-session-progress migration first';
  end if;
  if issues is null then
    raise exception 'ATHLETE_TRACK_PROGRESS_ISSUE_FK_NOT_READY: pilot.workout_issues does not exist -- apply the workout-issues migration first';
  end if;

  -- Nothing to do: the key is there and already has a delete action.
  if exists (select 1 from pg_constraint
              where conrelid = marks and conname = key_name and not (contype = 'f' and confdeltype = 'a')) then
    return;
  end if;

  lock table pilot.workout_issues in access exclusive mode nowait;
  lock table pilot.athlete_track_session_progress in access exclusive mode nowait;

  -- Read again under the locks: another run may have finished in between.
  if exists (select 1 from pg_constraint
              where conrelid = marks and conname = key_name and contype = 'f' and confdeltype = 'a') then
    alter table pilot.athlete_track_session_progress drop constraint pilot_athlete_track_session_progress_issue_fk;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = marks and conname = key_name) then
    alter table pilot.athlete_track_session_progress add constraint pilot_athlete_track_session_progress_issue_fk
      foreign key (organization_id, issue_id)
      references pilot.workout_issues(organization_id, issue_id)
      on delete set null (issue_id);
    comment on constraint pilot_athlete_track_session_progress_issue_fk on pilot.athlete_track_session_progress is
      'ON DELETE SET NULL (issue_id) only: the mark keeps its gym, block and state. With no action, deleting an athlete failed whenever PostgreSQL cascaded to the issued workouts before the development blocks (lane ATHDEL-FK-1).';
  end if;
end
$athlete_track_progress_issue_fk$;
