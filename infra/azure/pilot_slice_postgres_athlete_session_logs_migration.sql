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
-- THE KEYS.
--   * Primary key (organization_id, session_id): one log per session. A
--     session has exactly one athlete, so this is also one per athlete per
--     session.
--   * (organization_id, athlete_id) -> pilot.athletes, on delete cascade:
--     the log goes with the athlete at the retention purge.
--   * (organization_id, session_id, athlete_id) -> pilot.sessions, on delete
--     cascade: the log goes with its session, and a log naming one athlete
--     cannot point at another athlete's session. On update it is NO ACTION:
--     a session that has a log cannot be moved to another athlete while the
--     log is there, so one athlete's words never come to read as another's.
--     That key needs the unique index on pilot.sessions below. It cannot fail
--     on existing data: (organization_id, session_id) is already the primary
--     key, so every row is already unique on the wider set. It changes no
--     row and no column of pilot.sessions.
--
-- WHAT THIS DOES NOT DO. No app code reads or writes this table yet: the
-- module and routes are the plan's PR 4, after this is applied. Nothing
-- already stored is touched.
--
-- Idempotent: create table if not exists, if-not-exists indexes,
-- catalog-guarded constraints, no drops, no destructive alters. No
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

-- The wider key the session foreign key points at. Unique on its own,
-- because (organization_id, session_id) is pilot.sessions' primary key.
create unique index if not exists idx_pilot_sessions_org_session_athlete
  on pilot.sessions (organization_id, session_id, athlete_id);

-- The read path a later PR adds (one athlete's logs), and the athlete
-- cascade's own lookup.
create index if not exists idx_athlete_session_logs_athlete
  on pilot.athlete_session_logs (organization_id, athlete_id);

-- Every key and check is added separately from the table, catalog-guarded,
-- so a re-run over a table that already exists without one of them still
-- converges on having it. A same-named constraint that differs, or was left
-- NOT VALID, is not replaced here (that would take a drop); the runner's
-- readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_session_logs_pk'
      and conrelid = to_regclass('pilot.athlete_session_logs')
  ) then
    alter table pilot.athlete_session_logs
      add constraint pilot_athlete_session_logs_pk
      primary key (organization_id, session_id);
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
      foreign key (organization_id, session_id, athlete_id)
      references pilot.sessions (organization_id, session_id, athlete_id)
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

comment on column pilot.athlete_session_logs.session_quality is
  'Athlete self-report after training: how well the technique held up, 1-5, higher is better. NULL means not reported -- never 0, never a default. Never a band, threshold or readiness input (D-PK74-4).';

comment on column pilot.athlete_session_logs.first_technical_failure is
  'The athlete''s own words after training: what broke down first. 0-300 characters. NULL means not reported.';

comment on column pilot.athlete_session_logs.next_training_adjustment is
  'The athlete''s own words after training: what to change next time. 0-300 characters. NULL means not reported.';
