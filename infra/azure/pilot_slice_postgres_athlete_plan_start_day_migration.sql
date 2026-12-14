-- The day a started plan was started on, kept on its blocks (lane REDATE-1,
-- 17C-F6 = 23E-F1 of the outside review; App Overwatch's ruling and GO on
-- #2619).
--
-- pilot.athlete_development_blocks.start_day: one nullable date. The start
-- path (athleteTrackStart.ts) writes the day the coach sent, the same value on
-- every block of one start, next to start_id. Nothing else writes it: the
-- re-date (athletePlanAdvance.ts) moves only starts_on and ends_on, and the
-- block edit (athleteDevelopmentBlocks.ts) does not name it.
--
-- WHY. The repeat check on a start matched each block on its dates as they are
-- now. After "Re-date the rest from today" moved a whole start, re-sending the
-- original day matched nothing and wrote a second full set of blocks. No
-- existing column kept the original day (starts_on moves, start_id is an id,
-- created_at is the time of the write) and no audit row stores a date. With
-- this column a re-sent original day is the same start and writes nothing.
--
-- NULL IS THE ORDINARY CASE for every block that exists today and for every
-- block a coach writes by hand. Nothing is backfilled and no existing row
-- changes (OVERWATCH on #2619, Q = A, as the start-id migration did): a start
-- made before this column keeps the repeat check on its current dates.
--
-- A DAY AND NOTHING ELSE. Nothing may derive a load, readiness, adherence or
-- "behind" figure from it; the block table's own refusal list
-- (athleteDevelopmentBlocks.ts) applies unchanged. No index: the one read goes
-- by organization and athlete, which are indexed already. No default, no
-- constraint.
--
-- A RE-RUN TAKES NO LOCK. The `all` chain re-runs this file on every release,
-- and `add column if not exists` takes its table lock BEFORE it looks, so on
-- its own it would queue an ACCESS EXCLUSIVE lock on
-- pilot.athlete_development_blocks every release. The change below reads the
-- catalog first and runs only when the column is missing (the FU-1 pattern,
-- #2380, as pilot_slice_postgres_athlete_plan_start_id_migration.sql does); the
-- catalog read takes no table lock.
--
-- The guard RETURNS early rather than wrapping its statement in `if ... then`,
-- so the alter table begins a statement of its own: the pre-deploy schema check
-- (apps/web/scripts/pilot-verify-schema.mjs) splits a file on `;` and reads only
-- a statement that STARTS with `alter table`.
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-athlete-plan-start-day-migration.mjs) opens the
-- transaction and sets its lock timeout.
--
-- DEPENDS ON pilot.athlete_development_blocks with start_id (the
-- athlete-plan-start-id migration).

do $$
begin
  if to_regclass('pilot.athlete_development_blocks') is null then
    raise exception 'ATHLETE_PLAN_START_DAY_NOT_READY: pilot.athlete_development_blocks does not exist -- apply the athlete-development-blocks migration first';
  end if;
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.athlete_development_blocks')
       and attname = 'start_id' and not attisdropped
  ) then
    raise exception 'ATHLETE_PLAN_START_DAY_NOT_READY: pilot.athlete_development_blocks.start_id does not exist -- apply the athlete-plan-start-id migration first';
  end if;
end;
$$;

-- The start day, only when it is missing. Nullable, no default, no backfill.
do $$
begin
  if exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.athlete_development_blocks')
       and attname = 'start_day' and not attisdropped
  ) then
    return;
  end if;
  alter table pilot.athlete_development_blocks
    add column if not exists start_day date null;
end;
$$;

-- Its comment, only when it differs (COMMENT ON takes a lock on the table too).
do $$
declare
  wanted constant text := 'Optional. The day the coach sent when a start of a training plan wrote this block (athleteTrackStart.ts), the same on every block of one start. A re-date or a block edit never changes it, so a re-sent original day is matched to the start it made. Null on blocks written by hand and on starts made before the column. Says when the start was started and nothing else: no load, readiness or adherence is derived from it.';
begin
  if col_description(
       to_regclass('pilot.athlete_development_blocks'),
       (select attnum from pg_attribute
         where attrelid = to_regclass('pilot.athlete_development_blocks') and attname = 'start_day' and not attisdropped)
     ) is distinct from wanted then
    execute format('comment on column pilot.athlete_development_blocks.start_day is %L', wanted);
  end if;
end;
$$;
