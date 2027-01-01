-- An attempt can name the library drill it was made at (lane ATTEMPT-DRILL-1;
-- plan 8094260202 and OVERWATCH GO 8094327337 on issue #3013).
--
-- WHAT IT ADDS to pilot.training_attempts: drill_id, nullable, no default; its
-- key to pilot.drill_library; and a partial index. No stored row is changed: an
-- attempt from before this file, and one whose coach picked no drill, reads
-- null, which means "no drill was picked".
--
-- THE KEY carries organization_id, so an attempt cannot name another gym's
-- drill. It has no delete action, like the session plan's key onto the same
-- table (pilot_slice_postgres_session_scripts_migration.sql): deleting a drill
-- that an attempt names is refused. SET NULL would silently turn those attempts
-- into "no drill picked", and pilot-duplicate-reference-drills.mjs refuses to
-- run beside such a key.
--
-- THE VIEW pilot.v_training_attempts_effective is not redefined. The
-- training-attempt-reviews migration replaces it on every `all` run, and
-- PostgreSQL refuses that replacement (42P16) once the view has a column the
-- older text lacks. A reader joins drill_id beside the view.
--
-- NO CHECK ties drill_id to context_type: sparring-attempt-contexts drops or
-- refuses any other check on this table that mentions context_type. The writer
-- holds that rule.
--
-- LOCKS. The first apply takes SHARE ROW EXCLUSIVE on the library, then ACCESS
-- EXCLUSIVE on the attempts, so nobody is kept from reading attempts while it
-- waits for the library. The runner bounds each wait. The column is added
-- without rewriting the table. A re-run finds all three pieces in the catalog
-- and takes neither lock.
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-training-attempt-drill-migration.mjs) opens the
-- transaction.
--
-- DEPENDS ON pilot.training_attempts (training-attempts) and
-- pilot.drill_library (drill-library-v3).

do $training_attempt_drill$
declare
  attempts constant regclass := to_regclass('pilot.training_attempts');
  library constant regclass := to_regclass('pilot.drill_library');
begin
  if attempts is null then
    raise exception 'TRAINING_ATTEMPT_DRILL_NOT_READY: pilot.training_attempts does not exist -- apply the training-attempts migration first';
  end if;
  if library is null then
    raise exception 'TRAINING_ATTEMPT_DRILL_NOT_READY: pilot.drill_library does not exist -- apply the drill-library-v3 migration first';
  end if;

  if exists (select 1 from pg_attribute where attrelid = attempts and attname = 'drill_id' and not attisdropped)
     and exists (select 1 from pg_constraint where conrelid = attempts and conname = 'pilot_training_attempts_drill_fk')
     and to_regclass('pilot.idx_training_attempts_drill') is not null then
    return;
  end if;

  lock table pilot.drill_library in share row exclusive mode;
  lock table pilot.training_attempts in access exclusive mode;

  alter table pilot.training_attempts add column if not exists drill_id text null;

  if not exists (select 1 from pg_constraint where conrelid = attempts and conname = 'pilot_training_attempts_drill_fk') then
    alter table pilot.training_attempts
      add constraint pilot_training_attempts_drill_fk
      foreign key (organization_id, drill_id)
      references pilot.drill_library(organization_id, drill_id);
  end if;

  -- Serves the key's own check when a drill is deleted. Partial, because most
  -- attempts name no drill.
  create index if not exists idx_training_attempts_drill
    on pilot.training_attempts(organization_id, drill_id)
    where drill_id is not null;

  comment on column pilot.training_attempts.drill_id is
    'The library drill version the coach picked for this attempt. Null: no drill was picked, or the attempt is older than this column.';
end
$training_attempt_drill$;
