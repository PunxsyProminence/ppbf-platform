-- Athlete check-in: sleep opportunity and perceived fatigue (lane NUTRI-1, PR 1).
--
-- Source: docs/current/NUTRI1_PLAN.md, section 3 (where each field goes) and
-- section 4.1, migration 1. D-PK74-4 says sleep and recovery are logged with
-- the owner's fields; the log records and never judges.
--
-- WHAT THIS ADDS. Two nullable columns on pilot.athlete_check_ins, both
-- optional, both absent-by-default:
--
--   sleep_opportunity_hours  hours set aside for sleep (lights out to wake),
--                            0-24, one decimal. A QUANTITY, like sleep_hours,
--                            not a rating.
--   fatigue                  1-5 self-report, higher is WORSE.
--
-- Skipping either stays legal, exactly as it is for every other measure on
-- this table: absent is absent, and no default is invented. A bare check-in
-- with every field null is still a valid "I'm here". This file sets no
-- warning, band, target or default (D-PK74-4).
--
-- WHAT THIS DOES NOT DO. No app code reads or writes these columns yet: the
-- check-in route, the panel, CHECK_IN_COLUMNS and the fatigue scale's anchors
-- come in the next PR of the plan (section 5, PR 2), after this migration is
-- applied. Nothing already stored is touched.
--
-- Idempotent: add column if not exists, catalog-guarded constraints, no
-- drops, no destructive alters, no existing value altered. The constraint
-- form copies pilot_slice_postgres_athlete_check_in_measures_migration.sql.
-- No begin;/commit; here on purpose, matching this repo's
-- runner-opens-the-transaction convention (the runner is
-- apps/web/scripts/pilot-apply-athlete-recovery-checkin-measures-migration.mjs).

alter table pilot.athlete_check_ins
  add column if not exists sleep_opportunity_hours numeric(3,1) null;

alter table pilot.athlete_check_ins
  add column if not exists fatigue integer null;

-- The constraints are added separately from the columns, catalog-guarded, so
-- a re-run over an environment that already has the columns still converges
-- on having the checks. `add column ... check (...)` would skip the check
-- entirely whenever the column already existed. A same-named check that
-- admits more, or was left NOT VALID, is not replaced here (that would take a
-- drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_check_ins_sleep_opportunity_hours_check'
      and conrelid = to_regclass('pilot.athlete_check_ins')
  ) then
    alter table pilot.athlete_check_ins
      add constraint pilot_athlete_check_ins_sleep_opportunity_hours_check
      check (sleep_opportunity_hours is null or sleep_opportunity_hours between 0 and 24);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_check_ins_fatigue_check'
      and conrelid = to_regclass('pilot.athlete_check_ins')
  ) then
    alter table pilot.athlete_check_ins
      add constraint pilot_athlete_check_ins_fatigue_check
      check (fatigue is null or fatigue between 1 and 5);
  end if;
end
$$;

comment on column pilot.athlete_check_ins.sleep_opportunity_hours is
  'Hours the athlete reports having set aside for sleep (lights out to wake), 0-24, one decimal. A quantity, like sleep_hours, not a 1-5 rating. NULL means not reported.';

comment on column pilot.athlete_check_ins.fatigue is
  'Athlete self-report of perceived fatigue, 1-5, higher is WORSE -- 5 is the most tired, not a good day. NULL means not reported -- never 0, never a default.';
