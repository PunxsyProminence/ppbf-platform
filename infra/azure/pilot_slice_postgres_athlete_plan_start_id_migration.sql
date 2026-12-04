-- A stored start id on a started plan's blocks, and an index for the marks'
-- issue key (lane TRK-1, the W6-TRK follow-ups;
-- docs/current/READ1_UNVERIFIED_ROWS_2026-12-03.md section 3b, items 1 and 2).
--
-- 1. pilot.athlete_development_blocks.start_id: one nullable uuid. The start
--    path (athleteTrackStart.ts) writes one value on every block of one start.
--    Until now a start had no id: it was COMPUTED, the k-th block the athlete
--    holds for a plan block, oldest first (athletePlanProgress.ts,
--    athletePlanAdvance.ts). Deleting one earlier block shifted that count for
--    its plan block only, so a later start's blocks could be read as part of
--    an earlier start. The two reads group by start_id where it is set and keep
--    the computed grouping where it is null.
--
--    NULL IS THE ORDINARY CASE for every block that exists today and for every
--    block a coach writes by hand. Nothing is backfilled and no existing row
--    changes, so every block written before this read the same as before.
--
--    AN ID AND NOTHING ELSE. It says which blocks one start wrote. Nothing may
--    derive a load, readiness, adherence or "behind" figure from it; the block
--    table's own refusal list (athleteDevelopmentBlocks.ts) applies unchanged.
--    No index: nothing looks a block up by it (both reads go by organization
--    and athlete, which are indexed already).
--
-- 2. idx_athlete_track_session_progress_by_issue: pilot.athlete_track_session_progress
--    has a foreign key (organization_id, issue_id) into pilot.workout_issues
--    and no index under it, so a delete on workout_issues scanned the marks.
--    Partial, because most marks name no issue. It changes no behaviour.
--
-- A RE-RUN TAKES NO LOCK. The `all` chain re-runs this file on every release,
-- and `add column if not exists` / `create index if not exists` take their
-- table lock BEFORE they look, so on their own they would queue an ACCESS
-- EXCLUSIVE lock on pilot.athlete_development_blocks every release (every read
-- of the table waiting behind it). Each change below reads the catalog first
-- and runs only when its object is missing (the FU-1 pattern, #2380); the
-- catalog reads take no table lock.
--
-- Each guard RETURNS early rather than wrapping its statement in `if ... then`,
-- so the create index and the alter table each begin a statement of their own.
-- The pre-deploy schema check (apps/web/scripts/pilot-verify-schema.mjs) splits
-- a file on `;` and reads only a statement that STARTS with `create index` or
-- `alter table`; wrapped in an if, both objects would drop out of what it
-- expects, unnoticed. athletePlanStartIdMigration.pg.test.ts pins that it reads
-- both.
--
-- THE INDEX FIRST, THE COLUMN LAST, on the first apply. Locks are held to the
-- commit, so the ACCESS EXCLUSIVE lock on the blocks table is taken last and
-- held only for the rest of the transaction. Waiting for it while holding the
-- index build's SHARE lock on the marks table holds up writes to the marks for
-- up to the runner's lock_timeout (reads go on); the other order would hold up
-- every read of the blocks instead.
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-athlete-plan-start-id-migration.mjs) opens the
-- transaction and sets its lock timeout.
--
-- DEPENDS ON pilot.athlete_development_blocks (with source_track_block_id, the
-- athlete-development-block-source-track migration) and
-- pilot.athlete_track_session_progress (the athlete-track-session-progress
-- migration).

do $$
begin
  if to_regclass('pilot.athlete_development_blocks') is null then
    raise exception 'ATHLETE_PLAN_START_ID_NOT_READY: pilot.athlete_development_blocks does not exist -- apply the athlete-development-blocks migration first';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'pilot' and table_name = 'athlete_development_blocks'
       and column_name = 'source_track_block_id'
  ) then
    raise exception 'ATHLETE_PLAN_START_ID_NOT_READY: pilot.athlete_development_blocks.source_track_block_id does not exist -- apply the athlete-development-block-source-track migration first';
  end if;
  if to_regclass('pilot.athlete_track_session_progress') is null then
    raise exception 'ATHLETE_PLAN_START_ID_NOT_READY: pilot.athlete_track_session_progress does not exist -- apply the athlete-track-session-progress migration first';
  end if;
end;
$$;

-- The index under the marks' issue key (item 2 above), only when it is missing.
do $$
begin
  if to_regclass('pilot.idx_athlete_track_session_progress_by_issue') is not null then
    return;
  end if;
  create index if not exists idx_athlete_track_session_progress_by_issue
    on pilot.athlete_track_session_progress(organization_id, issue_id)
    where issue_id is not null;
end;
$$;

-- The start id (item 1 above), only when it is missing. Nullable, no default,
-- no backfill.
do $$
begin
  if exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.athlete_development_blocks')
       and attname = 'start_id' and not attisdropped
  ) then
    return;
  end if;
  alter table pilot.athlete_development_blocks
    add column if not exists start_id uuid null;
end;
$$;

-- Its comment, only when it differs (COMMENT ON takes a lock on the table too).
do $$
declare
  wanted constant text := 'Optional. One id shared by every block one start of a training plan wrote (athleteTrackStart.ts). The plan reads group a start by it, and null (every block written before it existed, and every block written by hand) keeps the computed grouping. Says which blocks belong together and nothing else: no load, readiness or adherence is derived from it.';
begin
  if col_description(
       to_regclass('pilot.athlete_development_blocks'),
       (select attnum from pg_attribute
         where attrelid = to_regclass('pilot.athlete_development_blocks') and attname = 'start_id' and not attisdropped)
     ) is distinct from wanted then
    execute format('comment on column pilot.athlete_development_blocks.start_id is %L', wanted);
  end if;
end;
$$;
