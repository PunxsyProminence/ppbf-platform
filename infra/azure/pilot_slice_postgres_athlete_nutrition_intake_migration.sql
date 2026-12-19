-- Athlete intake logs: the food, fluid and tolerance half of the food and supplements log (lane NUTRI-1, PR 6b).
--
-- Source: docs/current/NUTRI1_PLAN.md sections 3 and 4.1 and docs/current/NUTRI1_PR6_10_PLAN.md
-- section 2 (plan GO, App Overwatch on #2858). Words only (the owner's Stop_Rules): no calories, no
-- macros, no meal plan, nothing calculated.
--
-- WHAT THIS ADDS. One new table, pilot.athlete_intake_logs: one athlete's notes for one gym day, in
-- their own words. Every reported field is optional and stays NULL until given; no default is invented.
--
--   logged_on          the gym day the row is for (a date; the writer sets it from the gym's day)
--   intake_before      0-200 characters: what they had before training
--   intake_during      0-200 characters
--   intake_after       0-200 characters
--   hydration_note     0-200 characters
--   tolerance_note     0-200 characters: how it sat with them
--   body_mass_coach_note   0-300 characters: the athlete's note for the coach about body mass,
--                          shown to coaches as typed (OD-2026-12-16-005 ruling 3a)
--   supersedes_intake_id   the row this one corrects, null for the day's first row
--   created_by_account_id, created_at   who wrote it and when (the writer sets them; no default)
--
-- A CORRECTION is a new row for the SAME athlete and gym day that points at the row it replaces; the
-- original stays (OD-2026-12-16-005 ruling 1). The chain is enforced here, not left to the module:
--   * primary key (organization_id, intake_id);
--   * a second key (organization_id, athlete_id, logged_on, intake_id), the target of the correction key;
--   * at most one successor: a unique index on (organization_id, supersedes_intake_id) where it is not null;
--   * one first row per athlete per day: a unique partial index on (organization_id, athlete_id, logged_on)
--     where supersedes_intake_id is null. With the one-successor rule each day is one unbranched chain and
--     its current row is the one nothing replaces;
--   * a correction keeps the athlete AND the day and cannot cross gyms: a composite self key
--     (organization_id, athlete_id, logged_on, supersedes_intake_id) -> (organization_id, athlete_id,
--     logged_on, intake_id), NO ACTION on purpose (not RESTRICT): deleting an athlete removes the whole
--     chain in one statement through the athlete key, and the check runs at the end of that statement. A
--     day's first row has a null supersedes_intake_id, so the key does not apply to it (MATCH SIMPLE);
--   * a row cannot correct itself (check).
--
-- TENANCY AND DELETION. (organization_id, athlete_id) -> pilot.athletes, on delete cascade.
--
-- WHAT THIS DOES NOT DO. No app code reads or writes this table: the module and routes are plan PR 7,
-- after this is applied in production (a guard test fails any source file that names the table).
-- Nothing already stored is touched. The supplements half is PR 6a, its own migration.
--
-- GOING BACK. Additive: a go-back is a code revert and the table stays.
--
-- Idempotent: create table if not exists, if-not-exists indexes, catalog-guarded constraints, no drop and
-- no alter of an existing value. No begin;/commit; here on purpose, matching this repo's
-- runner-opens-the-transaction convention (the runner is
-- apps/web/scripts/pilot-apply-athlete-nutrition-intake-migration.mjs).

create table if not exists pilot.athlete_intake_logs (
  organization_id text not null,
  intake_id text not null,
  athlete_id text not null,
  logged_on date not null,
  intake_before text null,
  intake_during text null,
  intake_after text null,
  hydration_note text null,
  tolerance_note text null,
  body_mass_coach_note text null,
  supersedes_intake_id text null,
  created_by_account_id text not null,
  created_at timestamptz not null
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs
-- is not replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_pk'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_pk
      primary key (organization_id, intake_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_athlete_day_key'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_athlete_day_key
      unique (organization_id, athlete_id, logged_on, intake_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_supersedes_fk'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_supersedes_fk
      foreign key (organization_id, athlete_id, logged_on, supersedes_intake_id)
      references pilot.athlete_intake_logs (organization_id, athlete_id, logged_on, intake_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_intake_before_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_intake_before_check
      check (intake_before is null or char_length(intake_before) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_intake_during_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_intake_during_check
      check (intake_during is null or char_length(intake_during) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_intake_after_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_intake_after_check
      check (intake_after is null or char_length(intake_after) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_hydration_note_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_hydration_note_check
      check (hydration_note is null or char_length(hydration_note) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_tolerance_note_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_tolerance_note_check
      check (tolerance_note is null or char_length(tolerance_note) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_body_mass_coach_note_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_body_mass_coach_note_check
      check (body_mass_coach_note is null or char_length(body_mass_coach_note) <= 300);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_logs_not_self_check'
      and conrelid = to_regclass('pilot.athlete_intake_logs')
  ) then
    alter table pilot.athlete_intake_logs
      add constraint pilot_athlete_intake_logs_not_self_check
      check (supersedes_intake_id is null or supersedes_intake_id <> intake_id);
  end if;
end
$$;

-- At most one successor per row.
create unique index if not exists idx_athlete_intake_logs_successor
  on pilot.athlete_intake_logs (organization_id, supersedes_intake_id)
  where supersedes_intake_id is not null;

-- One first row per athlete per gym day (so one unbranched chain per day).
create unique index if not exists idx_athlete_intake_logs_day_root
  on pilot.athlete_intake_logs (organization_id, athlete_id, logged_on)
  where supersedes_intake_id is null;

-- The read path (one athlete's days), and the athlete cascade's own lookup.
create index if not exists idx_athlete_intake_logs_athlete
  on pilot.athlete_intake_logs (organization_id, athlete_id, logged_on);

comment on table pilot.athlete_intake_logs is
  'An athlete''s own food, fluid and tolerance notes for one gym day, in their words (NUTRI-1). Words only: no calories, macros or meal plan. A correction is a new row for the same athlete and day that points at the one it replaces; the original stays.';

comment on column pilot.athlete_intake_logs.body_mass_coach_note is
  'The athlete''s own note for the coach about body mass, shown as typed. 0-300 characters. NULL means not reported. No flag, alert or derived value.';

comment on column pilot.athlete_intake_logs.supersedes_intake_id is
  'The row this one corrects; NULL for the day''s first row. At most one correction per row, same athlete, same day, same gym.';
