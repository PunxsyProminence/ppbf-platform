-- Athlete session logs: the after-training log (lane NUTRI-1, PR 3).
--
-- Source: docs/current/NUTRI1_PLAN.md, section 3 (where each field goes),
-- section 4.1 migration 2, and section 5 row 3. The owner's recovery log row
-- (W-PHYS-06-A, seed_training_tracks.csv line 15) names "session quality,
-- first technical failure, next training adjustment" and places them in the
-- "after-session response note". D-PK74-4 says these are logged with the
-- owner's fields and the numbers never become clearance rules or readiness
-- thresholds: the log records and never judges.
--
-- WHAT THIS ADDS. One new table, pilot.athlete_session_logs, one row per
-- athlete per session, every reported field optional:
--
--   session_quality           1-5, higher is better: how well the technique
--                             held up, in the athlete's own judgement.
--   first_technical_failure   the athlete's own words, 0-300 characters.
--   next_training_adjustment  the athlete's own words, 0-300 characters.
--
-- Absent is absent: each is NULL until the athlete gives it, and no default
-- is invented. created_at and updated_at have no default either; the writer
-- (a later PR) sets them, as it does on pilot.sessions. This file sets no
-- warning, band, target or default (D-PK74-4).
--
-- THE KEYS (App Overwatch, answer on PR #2822: the staff-notes pattern; re-keyed by NUTRI-1 PR 3b,
-- App Overwatch's answer on PR #2824).
--   * Primary key (organization_id, session_id, athlete_id): one log per athlete per session
--     (docs/current/NUTRI1_PLAN.md section 3). A session can move to another athlete; each athlete's
--     own log on it then stands, and readers show each only while the session is that athlete's.
--     Another athlete's save never deletes or overwrites one athlete's own words.
--   * (organization_id, session_id) -> pilot.sessions, on delete cascade:
--     the log goes with its session, and cannot name a session that does
--     not exist or is another gym's.
--   * (organization_id, athlete_id) -> pilot.athletes, on delete cascade:
--     the log goes with the athlete at the retention purge, and cannot name
--     another gym's athlete.
--   That the session BELONGS TO that athlete is checked by the module inside
--   the write transaction (plan PR 4), and every reader shows a log only
--   while the session is still that athlete's, as session_staff_notes and
--   independent_executions do: a session can be moved to another athlete
--   (entities.ts writeSessionRow), and pilot.sessions is not altered here.
--
-- WHAT THIS DOES NOT DO. No app code reads or writes this table yet: the
-- module and routes are the plan's PR 4, after this is applied. Nothing
-- already stored is touched.
--
-- THE RE-KEY (PR 3b). #2822 first shipped the primary key as (organization_id, session_id), and that
-- was applied in production before any code wrote the table. On a database that holds that key, this
-- file locks the table, REFUSES (raises, so the runner rolls back) if it holds any row, and otherwise
-- drops that one key and adds the three-column key in its place. It never re-keys stored logs: a
-- table with rows is left exactly as it was, for a person to decide. That one guarded drop of an empty
-- table's key is the only exception to this repo's "no drops" rule here (App Overwatch on #2824: the
-- rule protects stored data, and there is none).
--
-- GOING BACK. The key keeps its name, pilot_athlete_session_logs_pk, with new columns, so the go-back
-- catalog compare (schema-catalog-compare.mjs) stops on it when going back from a release with this
-- revision to one with #2822's two-column key. That stop is expected; no code before NUTRI-1 PR 4
-- writes the table.
--
-- Idempotent: create table if not exists, if-not-exists indexes,
-- catalog-guarded constraints, no destructive alters beyond the
-- re-key drop above. No
-- begin;/commit; here on purpose, matching this repo's
-- runner-opens-the-transaction convention (the runner is
-- apps/web/scripts/pilot-apply-athlete-session-logs-migration.mjs).

create table if not exists pilot.athlete_session_logs (
  organization_id text not null,
  session_id text not null,
  athlete_id text not null,
  session_quality integer null,
  first_technical_failure text null,
  next_training_adjustment text null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- Every key and check is added separately from the table, catalog-guarded,
-- so a re-run over a table that already exists without one of them still
-- converges on having it. A same-named constraint that differs, or was left
-- NOT VALID, is not replaced here (that would take a drop), except #2822's
-- two-column key on an empty table (the re-key, first below); the runner's
-- readiness refuses it and nothing commits.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_pk'
      and conrelid = to_regclass('pilot.athlete_session_logs')
      and pg_get_constraintdef(oid) = 'PRIMARY KEY (organization_id, session_id)'
  ) then
    -- Held to commit: no row can be written between the check below and the drop, whatever order
    -- the statements around this block are in.
    lock table pilot.athlete_session_logs in access exclusive mode;
    if exists (select 1 from pilot.athlete_session_logs) then
      raise exception 'ATHLETE_SESSION_LOGS_REKEY_REFUSED: the table holds rows; stored logs are not re-keyed here';
    end if;
    alter table pilot.athlete_session_logs
      drop constraint pilot_athlete_session_logs_pk;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_pk'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_pk
      primary key (organization_id, session_id, athlete_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_session_fk'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_session_fk
      foreign key (organization_id, session_id)
      references pilot.sessions (organization_id, session_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_session_quality_check'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_session_quality_check
      check (session_quality is null or session_quality between 1 and 5);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_first_technical_failure_check'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_first_technical_failure_check
      check (first_technical_failure is null or char_length(first_technical_failure) <= 300);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_next_training_adjustment_check'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_next_training_adjustment_check
      check (next_training_adjustment is null or char_length(next_training_adjustment) <= 300);
  end if;
end
$$;

-- The read path (one athlete's logs), and the athlete cascade's own lookup.
-- After the do block (PR 3b), so a re-key takes its exclusive lock first and two
-- runners at once queue on it instead of both holding SHARE from this index.
create index if not exists idx_athlete_session_logs_athlete
  on pilot.athlete_session_logs (organization_id, athlete_id);

comment on column pilot.athlete_session_logs.session_quality is
  'Athlete self-report after training: how well the technique held up, 1-5, higher is better. NULL means not reported -- never 0, never a default. Never a band, threshold or readiness input (D-PK74-4).';

comment on column pilot.athlete_session_logs.first_technical_failure is
  'The athlete''s own words after training: what broke down first. 0-300 characters. NULL means not reported.';

comment on column pilot.athlete_session_logs.next_training_adjustment is
  'The athlete''s own words after training: what to change next time. 0-300 characters. NULL means not reported.';
